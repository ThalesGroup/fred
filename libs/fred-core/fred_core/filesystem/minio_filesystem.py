# Copyright Thales 2025
#
# Licensed under the Apache License, Version 2.0 (the "License");
# You may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import asyncio
import logging
import os
import re
from io import BytesIO
from typing import List, Set
from urllib.parse import urlparse

import certifi
import urllib3
from fred_core.filesystem.structures import (
    BaseFilesystem,
    FilesystemResourceInfo,
    FilesystemResourceInfoResult,
    FilesystemWriteSettledError,
)
from minio import Minio
from minio.deleteobjects import DeleteObject
from minio.error import S3Error

logger = logging.getLogger(__name__)


class MinioFilesystem(BaseFilesystem):
    """
    Async MinIO/S3 filesystem with Unix-style utilities.

    Each instance is tied to a single bucket.
    Dossiers sont simulés via préfixe.
    """

    def __init__(
        self,
        endpoint: str,
        access_key: str,
        secret_key: str,
        bucket_name: str,
        secure: bool,
        require_erasure: bool = False,
    ):
        """
        Initialize a MinIO client and create the bucket if it does not exist.

        Args:
            endpoint (str): MinIO endpoint in the format scheme://host:port, without a path.
            access_key (str): Access key.
            secret_key (str): Secret key.
            bucket_name (str): Name of the bucket to use.
            secure (bool): Whether to use TLS.
        """
        parsed = urlparse(endpoint)
        if parsed.path not in (None, "") and parsed.path != "/":
            raise RuntimeError(
                f"Invalid MinIO endpoint: '{endpoint}'. Must not include path."
            )

        self._clean_endpoint = parsed.netloc or endpoint.replace(
            "https://", ""
        ).replace("http://", "")
        self.secure = secure
        self.bucket_name = bucket_name
        self.require_erasure = require_erasure

        self.client = Minio(
            self._clean_endpoint,
            access_key=access_key,
            secret_key=secret_key,
            secure=secure,
            # An SDK retry can return success while a preceding timed-out PUT
            # remains in flight. The lifecycle journal must see that uncertainty.
            http_client=urllib3.PoolManager(
                timeout=urllib3.Timeout(connect=5, read=300),
                maxsize=10,
                cert_reqs="CERT_REQUIRED",
                ca_certs=os.environ.get("SSL_CERT_FILE") or certifi.where(),
                retries=False,
            )
            if require_erasure
            else None,
        )

        # Prefix injected externally by the app if needed (ex: user_id/)
        self.prefix: str | None = None

        if not self.client.bucket_exists(bucket_name):
            self.client.make_bucket(bucket_name)
            logger.info("bucket=%s created", bucket_name)

        if require_erasure:
            self._verify_erasure()

    def _verify_erasure(self) -> None:
        # Suspended buckets can still contain old versions. An ordinary DELETE
        # there only creates a marker and cannot acknowledge physical erasure.
        if self.client.get_bucket_versioning(self.bucket_name).status is not None:
            raise RuntimeError("Conversation bucket must never have versioning enabled")

    def _resolve_path(self, path: str) -> str:
        """
        Normalize a MinIO path and prevent escaping the assigned namespace.
        Removes redundant slashes and automatically applies the prefix if defined.

        Args:
            path (str): User-provided path.

        Returns:
            str: Normalized and safe path.
        """

        path = path.lstrip("/")

        if not self.prefix:
            resolved = path
        else:
            # Remove existing prefix if present
            stripped = path
            if stripped.startswith(self.prefix):
                stripped = stripped[len(self.prefix) :]
            resolved = f"{self.prefix}{stripped}"

        logger.debug(
            "bucket=%s prefix=%s input=%s resolved=%s",
            self.bucket_name,
            self.prefix,
            path,
            resolved,
        )
        return resolved

    # --- Core FS API ---

    async def read(self, path: str) -> bytes:
        """
        Read the contents of a file from MinIO as raw bytes.

        This method retrieves the object at the specified path and returns its
        complete content as a bytes object.

        Args:
            path (str): The path of the object to read.

        Returns:
            bytes: The full content of the object.
        """
        resolved = self._resolve_path(path)
        logger.info("bucket=%s", self.bucket_name)

        def _read() -> bytes:
            try:
                obj = self.client.get_object(self.bucket_name, resolved)
                try:
                    return obj.read()
                finally:
                    # release_conn() returns the connection to urllib3's shared pool.
                    obj.close()
                    obj.release_conn()
            except S3Error as exc:
                if exc.code == "NoSuchKey":
                    raise FileNotFoundError(f"Object not found: {path}") from exc
                raise

        return await asyncio.to_thread(_read)

    async def write(self, path: str, data: bytes | str) -> None:
        """
        Write data to a MinIO file. Accepts bytes or a string.
        Raises an error if the parent directory does not exist.

        Args:
            path (str): Target path.
            data (bytes | str): Content to write.
        """
        full = self._resolve_path(path)

        if isinstance(data, str):
            data_bytes = data.encode("utf-8")
        else:
            data_bytes = data

        logger.info(
            "bucket=%s bytes=%d",
            self.bucket_name,
            len(data_bytes),
        )

        def _write() -> None:
            try:
                parent = "/".join(full.rstrip("/").split("/")[:-1])
                if parent:
                    objs = list(
                        self.client.list_objects(
                            self.bucket_name, prefix=parent + "/", recursive=False
                        )
                    )
                    if not objs:
                        raise FileNotFoundError(
                            f"Parent path '{parent}' does not exist. Cannot write '{full}'."
                        )
            except Exception as exc:
                if getattr(self, "require_erasure", False):
                    raise FilesystemWriteSettledError(
                        "filesystem_write_refused"
                    ) from exc
                raise
            self._put(full, data_bytes)

        await asyncio.to_thread(_write)

    def _put(self, path: str, data: bytes) -> None:
        """One shared upload path for directory markers and file contents."""
        try:
            self.client.put_object(
                self.bucket_name,
                path,
                data=BytesIO(data),
                length=len(data),
            )
        except S3Error as exc:
            # Above 5 MiB the SDK can have parallel multipart writes. A final
            # refusal alone cannot attest their termination or cleanup.
            if (
                getattr(self, "require_erasure", False)
                and len(data) <= 5 * 1024 * 1024
                and exc.response is not None
                and exc.response.status in (400, 401, 403, 404, 412, 413, 422)
                and exc.code
                in (
                    "AccessDenied",
                    "InvalidAccessKeyId",
                    "SignatureDoesNotMatch",
                    "NoSuchBucket",
                    "InvalidArgument",
                    "InvalidDigest",
                    "BadDigest",
                    "EntityTooLarge",
                    "PreconditionFailed",
                )
            ):
                raise FilesystemWriteSettledError("filesystem_write_refused") from exc
            raise

    async def list(self, prefix: str = "") -> List[FilesystemResourceInfoResult]:
        """
        List files and virtual directories under a given prefix.
        Returns a list of FilesystemResourceInfoResult objects.

        Args:
            prefix (str): Object key prefix, like a folder path.

        Returns:
            List[FilesystemResourceInfoResult]: List of files and directories.
        """
        full_prefix = self._resolve_path(prefix)
        # S3/MinIO prefixes are raw string matches, so a configured root like
        # "team-a" would also return "team-alpha/..." objects. Terminate the
        # prefix with a slash so listings stay inside the directory boundary; an
        # empty prefix (whole-bucket listing) is preserved as-is.
        list_prefix = f"{full_prefix.rstrip('/')}/" if full_prefix else ""
        logger.info("bucket=%s", self.bucket_name)

        def _list() -> List[FilesystemResourceInfoResult]:
            # Keep SDK I/O and metadata conversion off the request event loop.
            all_objects = list(
                self.client.list_objects(
                    self.bucket_name, prefix=list_prefix, recursive=True
                )
            )
            results: List[FilesystemResourceInfoResult] = []

            # Files
            for obj in all_objects:
                if obj.object_name is not None and not obj.object_name.endswith("/"):
                    results.append(
                        FilesystemResourceInfoResult(
                            path=obj.object_name,
                            size=obj.size,
                            type=FilesystemResourceInfo.FILE,
                            modified=obj.last_modified,
                        )
                    )

            # Infer directories from prefixes
            dirs: Set[str] = set()
            for obj in all_objects:
                if obj.object_name is not None:
                    parts = obj.object_name.split("/")
                    for i in range(1, len(parts)):
                        dirs.add("/".join(parts[:i]))

            for d in dirs:
                results.append(
                    FilesystemResourceInfoResult(
                        path=d,
                        size=None,
                        type=FilesystemResourceInfo.DIRECTORY,
                        modified=None,
                    )
                )

            # Sort by path to emulate 'ls -alh'
            results.sort(key=lambda x: x.path)
            return results

        return await asyncio.to_thread(_list)

    async def delete(self, path: str, *, recursive: bool = True) -> None:
        """
        Delete a file or object from the bucket.

        Args:
            path (str): Path of the object to delete.
        """

        resolved = self._resolve_path(path)
        if not resolved.rstrip("/"):
            raise ValueError("Deleting the filesystem root is forbidden")
        logger.info("bucket=%s", self.bucket_name)
        # Recursive by design: delete everything under the prefix (a folder and its contents),
        # then the object / directory marker itself — so a folder is removed whether empty or full.
        prefix = resolved.rstrip("/") + "/"

        def _delete() -> None:
            if getattr(self, "require_erasure", False):
                self._verify_erasure()
            if not recursive:
                self.client.remove_object(self.bucket_name, resolved)
                return
            to_remove = [
                DeleteObject(obj.object_name)
                for obj in self.client.list_objects(
                    self.bucket_name, prefix=prefix, recursive=True
                )
                if obj.object_name is not None
            ]
            if to_remove:
                errors = list(self.client.remove_objects(self.bucket_name, to_remove))
                for error in errors:
                    logger.warning(
                        "object removal failed error_category=%s",
                        type(error).__name__,
                    )
                if errors:
                    raise RuntimeError("Failed to delete MinIO objects")
            self.client.remove_object(self.bucket_name, resolved)
            self.client.remove_object(self.bucket_name, prefix)

        await asyncio.to_thread(_delete)

    async def print_root_dir(self) -> str:
        """
        Return the logical root URI of the filesystem.

        Returns:
            str: Root URI in the format scheme://host/bucket.
        """
        scheme = "https" if self.secure else "http"
        return f"{scheme}://{self._clean_endpoint}/{self.bucket_name}"

    async def mkdir(self, path: str) -> None:
        """
        Simulate a directory in MinIO by creating a zero-byte object
        with a trailing slash. This ensures the directory appears in listings.

        Args:
            path (str): Directory path to create.
        """

        # Ensure path ends with a slash
        dir_path = self._resolve_path(path).rstrip("/") + "/"
        logger.info("bucket=%s", self.bucket_name)

        await asyncio.to_thread(self._put, dir_path, b"")

    async def exists(self, path: str) -> bool:
        """
        Check if a file or "directory" exists.
        Returns True if the object exists or at least one object has this prefix.

        Args:
            path (str): Path to check.

        Returns:
            bool: True if the file or directory exists.
        """

        full = self._resolve_path(path)

        def _exists() -> bool:
            try:
                logger.info("stat bucket=%s", self.bucket_name)
                self.client.stat_object(self.bucket_name, full)
                return True
            except Exception:
                objs = list(
                    self.client.list_objects(
                        self.bucket_name,
                        prefix=full.rstrip("/") + "/",
                        recursive=False,
                    )
                )
                logger.info(
                    "list bucket=%s count=%d",
                    self.bucket_name,
                    len(objs),
                )
                return len(objs) > 0

        return await asyncio.to_thread(_exists)

    async def cat(self, path: str) -> str:
        """
        Read the contents of a file from MinIO and decode it as UTF-8.

        This method retrieves the object at the specified path, reads its content,
        and returns it as a string. Use this for text files.

        Args:
            path (str): The path of the file to read.

        Returns:
            str: The content of the file decoded as UTF-8.
        """
        data = await self.read(path)
        return data.decode("utf-8")

    async def stat(self, path: str) -> FilesystemResourceInfoResult:
        """
        Return metadata about a file or "directory" as a FilesystemResourceInfoResult.
        In MinIO, directories are virtual: even empty prefixes are reported as directories.

        Args:
            path (str): Object key or directory prefix.

        Returns:
            FilesystemResourceInfoResult: Metadata including type, size, and modification date.
        """
        full = self._resolve_path(path)

        def _stat() -> FilesystemResourceInfoResult:
            try:
                logger.info("file bucket=%s", self.bucket_name)
                obj = self.client.stat_object(self.bucket_name, full)
                if not full.endswith("/"):
                    return FilesystemResourceInfoResult(
                        path=full,
                        size=obj.size,
                        type=FilesystemResourceInfo.FILE,
                        modified=obj.last_modified,
                    )
            except S3Error as exc:
                if exc.code not in {"NoSuchKey", "NoSuchObject", "NotFound"}:
                    raise

            prefix = full.rstrip("/") + "/"
            children = list(
                self.client.list_objects(
                    self.bucket_name, prefix=prefix, recursive=False
                )
            )
            if children:
                return FilesystemResourceInfoResult(
                    path=full.rstrip("/"),
                    size=None,
                    type=FilesystemResourceInfo.DIRECTORY,
                    modified=None,
                )
            raise FileNotFoundError(f"{path} not found")

        return await asyncio.to_thread(_stat)

    async def grep(self, pattern: str, prefix: str = "") -> List[str]:
        """
        Search for a regex pattern in files under a given prefix.
        Returns a list of paths where the pattern matches.

        Args:
            pattern (str): Regular expression pattern to search for.
            prefix (str): Object key prefix to limit the search.

        Returns:
            List[str]: Paths of files matching the pattern.
        """
        regex = re.compile(pattern)
        full_prefix = self._resolve_path(prefix)
        matches = []

        for entry in await self.list(full_prefix):
            if entry.is_file():
                content = await self.cat(entry.path)
                if regex.search(content):
                    matches.append(entry.path)

        return matches
