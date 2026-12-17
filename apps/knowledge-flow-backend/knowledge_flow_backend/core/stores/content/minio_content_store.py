# Copyright Thales 2025
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import io
import logging
import os
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import BinaryIO, List, Optional, cast
from urllib.parse import urlparse

from minio import Minio
from minio.error import S3Error

from knowledge_flow_backend.common.cancellation import raise_if_cancelled
from knowledge_flow_backend.core.stores.content.base_content_store import BaseContentStore, DocumentFileSelector, FileMetadata, StoredObjectInfo

logger = logging.getLogger(__name__)


class _ResponseRaw(io.RawIOBase):
    """Raw readable wrapper over MinIO/urllib3 response (no buffering)."""

    def __init__(self, resp):
        self._resp = resp
        self._closed = False

    def readable(self) -> bool:
        return True

    def readinto(self, b) -> int:  # <-- no type annotation; accepts any writable buffer
        if self._closed:
            return 0
        mv = memoryview(b).cast("B")  # write into the caller-provided buffer
        data = self._resp.read(len(mv))
        if not data:
            return 0
        n = len(data)
        mv[:n] = data
        return n

    def close(self) -> None:
        if not self._closed:
            if hasattr(self._resp, "close") and callable(self._resp.close):
                self._resp.close()
            if hasattr(self._resp, "release_conn") and callable(self._resp.release_conn):
                self._resp.release_conn()
            self._closed = True
        super().close()

    @property
    def closed(self) -> bool:
        return self._closed


class MinioStorageBackend(BaseContentStore):
    """
    MinIO content store for uploading files to two distinct MinIO buckets:
    one for documents and one for generic objects/assets.
    """

    def __init__(
        self,
        endpoint: str,
        access_key: str,
        secret_key: str,
        document_bucket: str,
        object_bucket: str,
        secure: bool,
        public_endpoint: Optional[str] = None,
        public_secure: Optional[bool] = None,
    ):
        """
        Initializes the MinIO client and ensures both buckets exist.
        """
        self.document_bucket = document_bucket
        self.object_bucket = object_bucket
        self.buckets = {
            self.document_bucket,
            self.object_bucket,
        }

        parsed = urlparse(endpoint)
        if parsed.path and parsed.path != "/":
            raise RuntimeError(
                f"❌ Invalid MinIO endpoint: '{endpoint}'.\n"
                "👉 The endpoint must not include a path. Use only scheme://host:port.\n"
                "   Example: 'http://localhost:9000', NOT 'http://localhost:9000/minio'"
            )

        # Strip scheme if needed
        clean_endpoint = endpoint.replace("https://", "").replace("http://", "")
        try:
            self.client = Minio(clean_endpoint, access_key=access_key, secret_key=secret_key, secure=secure)
        except ValueError as e:
            logger.error(f"[CONTENT][MINIO] Failed to initialize MinIO client: {e}")
            raise

        # Create a separate client for presigned URLs when a public endpoint (ingress) is configured.
        # The presigned URL signature is bound to the hostname, so we need a client
        # that signs against the public endpoint (ingress) that browsers will use.
        if public_endpoint:
            parsed_public = urlparse(public_endpoint)
            clean_public = public_endpoint.replace("https://", "").replace("http://", "")
            inferred_secure = public_secure if public_secure is not None else (parsed_public.scheme == "https")
            self.public_client = Minio(clean_public, access_key=access_key, secret_key=secret_key, secure=inferred_secure)
        else:
            self.public_client = self.client

        # Ensure both buckets exist or create them
        for bucket_name in self.buckets:
            if not self.client.bucket_exists(bucket_name):
                self.client.make_bucket(bucket_name)
                logger.info(f"[CONTENT][MINIO] Bucket '{bucket_name}' created successfully.")

    # ----------------------------------------------------------------------
    # DOCUMENT-RELATED METHODS (Use self.document_bucket)
    # ----------------------------------------------------------------------

    def save_content(self, document_uid: str, document_dir: Path):
        """
        Uploads all files in the given directory to the document bucket.
        """
        for file_path in document_dir.rglob("*"):
            if file_path.is_file():
                object_name = f"{document_uid}/{file_path.relative_to(document_dir)}"
                try:
                    # MODIFIED: Use document_bucket
                    self.client.fput_object(self.document_bucket, object_name, str(file_path))
                    logger.info(f"[CONTENT][MINIO] object={object_name} to document bucket='{self.document_bucket}'.")
                except S3Error as e:
                    logger.error(f"[CONTENT][MINIO] Failed to upload path={file_path}: {e}")
                    raise ValueError(f"Failed to upload '{file_path}': {e}")

    def _upload_folder(self, document_uid: str, local_path: Path, subfolder: str):
        """
        Uploads all files inside `local_path` to the document bucket.
        """
        if not local_path.exists() or not local_path.is_dir():
            raise ValueError(f"Path {local_path} does not exist or is not a directory")

        for file_path in local_path.rglob("*"):
            if file_path.is_file():
                raise_if_cancelled("uploading document files")
                relative_path = file_path.relative_to(local_path)
                object_name = f"{document_uid}/{subfolder}/{relative_path}"

                try:
                    # MODIFIED: Use document_bucket
                    self.client.fput_object(self.document_bucket, object_name, str(file_path))
                    logger.info(f"[CONTENT][MINIO] object={object_name} to document bucket='{self.document_bucket}'")
                except S3Error as e:
                    logger.error(f"[CONTENT][MINIO] Failed to upload '{file_path}' as '{object_name}': {e}")
                    raise ValueError(f"Upload failed for '{object_name}': {e}")

    def save_input(self, document_uid: str, input_dir: Path) -> None:
        self._upload_folder(document_uid, input_dir, subfolder="input")

    def save_output(self, document_uid: str, output_dir: Path) -> None:
        self._upload_folder(document_uid, output_dir, subfolder="output")

    def delete_content(self, document_uid: str) -> None:
        """
        Deletes all objects in the document bucket under the given document UID prefix.
        """
        try:
            # MODIFIED: Use document_bucket
            objects_to_delete = self.client.list_objects(self.document_bucket, prefix=f"{document_uid}/", recursive=True)
            deleted_any = False

            for obj in objects_to_delete:
                if obj.object_name is None:
                    raise RuntimeError(f"MinIO object has no name: {obj}")
                self.client.remove_object(self.document_bucket, obj.object_name)
                logger.info(f"[CONTENT][MINIO] Deleted object='{obj.object_name}' from document bucket='{self.document_bucket}'.")
                deleted_any = True

            if not deleted_any:
                logger.warning(f"[CONTENT][MINIO] No objects found to delete for document_uid={document_uid}.")
        except S3Error as e:
            logger.error(f"[CONTENT] Failed to delete objects document_uid={document_uid}: {e}")
            raise ValueError(f"Failed to delete document content from MinIO: {e}")

    def list_document_uids(self, *, strict: bool = False) -> List[str]:
        """
        Return the set of top-level prefixes (document_uids) stored in the document bucket.

        `strict=False` (default): a listing failure logs and returns an empty list
        (existing best-effort behavior, relied on by `audit_stores`). `strict=True`
        (the vector-metadata repair path, #2234) never does that -- it re-raises, so
        a real S3/MinIO error can never be mistaken for "no documents have content".
        """
        try:
            objects = self.client.list_objects(self.document_bucket, recursive=True)
            doc_uids: set[str] = set()
            for obj in objects:
                if not obj.object_name:
                    continue
                prefix = obj.object_name.split("/", 1)[0]
                if prefix:
                    doc_uids.add(prefix)
            return sorted(doc_uids)
        except S3Error as e:
            logger.warning(f"[CONTENT][MINIO] Failed to list document prefixes in bucket '{self.document_bucket}': {e}")
            if strict:
                raise
            return []

    def get_output_artifact(self, doc_path: str) -> bytes:
        try:
            response = self.client.get_object(self.document_bucket, doc_path)
            try:
                return response.read()
            finally:
                # release_conn() returns the urllib3 connection to the pool; without
                # it every preview fetch leaks one and eventually exhausts the pool.
                response.close()
                response.release_conn()
        except S3Error as e:
            logger.error(f"[CONTENT][MINIO] Error fetching derived artifact path={doc_path}: {e}")
            raise FileNotFoundError(f"Derived artifact not found: {doc_path}")

    def put_output_artifact(self, doc_path: str, data: bytes, *, content_type: str) -> None:
        try:
            self.client.put_object(
                self.document_bucket,
                doc_path,
                io.BytesIO(data),
                length=len(data),
                content_type=content_type,
            )
            logger.info(f"[CONTENT][MINIO] Wrote derived artifact object={doc_path} bytes={len(data)}")
        except S3Error as e:
            logger.error(f"[CONTENT][MINIO] Failed to write derived artifact path={doc_path}: {e}")
            raise ValueError(f"Failed to write derived artifact '{doc_path}': {e}")

    def delete_output_artifact(self, doc_path: str) -> None:
        # S3 DeleteObject is already a no-op on a missing key.
        try:
            self.client.remove_object(self.document_bucket, doc_path)
            logger.info(f"[CONTENT][MINIO] Deleted derived artifact object={doc_path}")
        except S3Error as e:
            if getattr(e, "code", "") in {"NoSuchKey", "NoSuchObject"}:
                return
            raise

    def list_output_artifacts(self, artifact_name: str) -> List[StoredObjectInfo]:
        # S3 listing is prefix-only and the uid comes first in the key, so the whole
        # document bucket is walked and filtered here. Fine for local stacks.
        suffix = f"/output/{artifact_name}"
        items: List[StoredObjectInfo] = []
        try:
            for obj in self.client.list_objects(self.document_bucket, recursive=True):
                name = obj.object_name
                if not name or not name.endswith(suffix):
                    continue
                document_uid = name.split("/", 1)[0]
                if name != f"{document_uid}{suffix}":
                    continue
                items.append(
                    StoredObjectInfo(
                        key=name,
                        size=obj.size or 0,
                        file_name=artifact_name,
                        content_type=None,
                        modified=obj.last_modified,
                        etag=obj.etag,
                        document_uid=document_uid,
                    )
                )
        except S3Error as e:
            raise RuntimeError(f"[CONTENT][MINIO] list_output_artifacts failed for '{artifact_name}': {e}") from e
        return items

    def get_media(self, document_uid: str, media_id: str) -> BinaryIO:
        media_object = f"{document_uid}/output/media/{media_id}"
        try:
            # MODIFIED: Use document_bucket
            resp = self.client.get_object(self.document_bucket, media_object)
            return io.BufferedReader(_ResponseRaw(resp))  # ← stream, not BytesIO
        except S3Error as e:
            logger.error(f"Error fetching media {media_id} for document {document_uid}: {e}")
            raise FileNotFoundError(f"Failed to retrieve media: {e}")

    def clear(self) -> None:
        """
        Deletes all objects in BOTH the document and object buckets.
        """
        for bucket_name in self.buckets:
            try:
                objects_to_delete = self.client.list_objects(bucket_name, recursive=True)
                deleted_any = False

                for obj in objects_to_delete:
                    if obj.object_name is None:
                        raise RuntimeError(f"MinIO object has no name: {obj}")
                    self.client.remove_object(bucket_name, obj.object_name)
                    logger.info(f"🗑️ Deleted '{obj.object_name}' from bucket '{bucket_name}'.")
                    deleted_any = True

                if not deleted_any:
                    logger.warning(f"[CONTENT][MINIO] No objects found to delete in bucket '{bucket_name}'.")

            except S3Error as e:
                logger.error(f"[CONTENT][MINIO] Failed to delete objects from bucket '{bucket_name}': {e}")
                raise ValueError(f"Failed to clear content from MinIO bucket '{bucket_name}': {e}")

    def get_local_copy(self, document_uid: str, destination_dir: Path, *, select_files: DocumentFileSelector | None = None) -> Path:
        """Download the selected stored paths into the worker's directory."""
        try:
            object_names: dict[Path, str] = {}
            for obj in self.client.list_objects(self.document_bucket, prefix=f"{document_uid}/", recursive=True):
                if obj.object_name is None:
                    raise RuntimeError(f"[CONTENT][MINIO] MinIO object has no name: {obj}")
                object_names[Path(obj.object_name).relative_to(document_uid)] = obj.object_name
            if not object_names:
                raise FileNotFoundError(f"[CONTENT][MINIO] No content found for document: {document_uid}")

            paths = object_names.keys() if select_files is None else select_files(object_names.keys())
            for relative_path in paths:
                target_path = destination_dir / relative_path
                target_path.parent.mkdir(parents=True, exist_ok=True)
                self.client.fget_object(self.document_bucket, object_names[relative_path], str(target_path))

            logger.info(f"[CONTENT][MINIO] Restored document {document_uid} to {destination_dir}")
            return destination_dir

        except S3Error as e:
            logger.error(f"[CONTENT][MINIO] Failed to restore document {document_uid}: {e}")
            raise

    def _get_primary_object_name(self, document_uid: str) -> str:
        """Helper to find the object_name of the primary input file in the document bucket."""
        prefix = f"{document_uid}/input/"
        # MODIFIED: Use document_bucket
        objects = list(self.client.list_objects(self.document_bucket, prefix=prefix, recursive=True))
        if not objects:
            raise FileNotFoundError(f"[CONTENT][MINIO] No input content found for document: {document_uid}")

        # Assume the first object in the input folder is the primary file
        if objects[0].object_name is None:
            raise RuntimeError(f"[CONTENT][MINIO] MinIO object has no name: {objects[0]}")

        return objects[0].object_name

    def get_file_metadata(self, document_uid: str) -> FileMetadata:
        """
        Retrieves metadata (size, file_name, content_type) from the document bucket.
        """
        object_name = self._get_primary_object_name(document_uid)

        try:
            # MODIFIED: Use document_bucket
            stat = self.client.stat_object(self.document_bucket, object_name)

            file_name = Path(object_name).name

            if stat.size is None:
                logger.error(f"[CONTENT][MINIO] File size is None for {object_name}")
                raise ValueError(f"[CONTENT][MINIO] File size is None for {object_name}")

            return FileMetadata(
                size=stat.size,
                file_name=file_name,
                content_type=stat.content_type,
            )
        except S3Error as e:
            logger.error(f"[CONTENT][MINIO] Error fetching metadata for {object_name}: {e}")
            raise FileNotFoundError(f"[CONTENT][MINIO] Failed to retrieve file metadata: {e}")

    def get_content_range(self, document_uid: str, start: int, length: int) -> BinaryIO:
        object_name = self._get_primary_object_name(document_uid)
        try:
            # MODIFIED: Use document_bucket
            resp = self.client.get_object(
                bucket_name=self.document_bucket,
                object_name=object_name,
                offset=start,
                length=length,
            )
            return io.BufferedReader(_ResponseRaw(resp))
        except S3Error as e:
            logger.error(f"[CONTENT][MINIO] Error fetching range for {object_name} ({start}-{start + length - 1}): {e}")
            raise FileNotFoundError(f"[CONTENT][MINIO] Failed to retrieve content range: {e}")

    def get_content(self, document_uid: str) -> BinaryIO:
        object_name = self._get_primary_object_name(document_uid)
        try:
            # MODIFIED: Use document_bucket
            resp = self.client.get_object(self.document_bucket, object_name)
            return io.BufferedReader(_ResponseRaw(resp))
        except S3Error as e:
            logger.error(f"Error fetching content for {document_uid}: {e}")
            raise FileNotFoundError(f"Failed to retrieve original content: {e}")

    # ----------------------------------------------------------------------
    # GENERIC OBJECT-RELATED METHODS (Use self.object_bucket)
    # ----------------------------------------------------------------------

    @staticmethod
    def _now_utc(dt: Optional[datetime]) -> Optional[datetime]:
        if dt is None:
            return None
        return dt.astimezone(timezone.utc)

    @staticmethod
    def _basename(key: str) -> str:
        return os.path.basename(key.rstrip("/"))

    @staticmethod
    def _normalize_key(key: str) -> str:
        k = (key or "").lstrip("/")
        if not k:
            raise ValueError("Empty object key")
        return k

    def put_object(self, key: str, stream: BinaryIO, *, content_type: str) -> StoredObjectInfo:
        """
        Store/replace arbitrary binary 'key' in the object bucket.
        """
        object_name = self._normalize_key(key)

        # MinIO requires known length → spool to temp
        with tempfile.SpooledTemporaryFile(max_size=64 * 1024 * 1024, mode="w+b") as tmp:
            size = 0
            while True:
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                tmp.write(chunk)
                size += len(chunk)
            tmp.seek(0)

            try:
                ct = content_type or "application/octet-stream"
                # MODIFIED: Use object_bucket
                self.client.put_object(self.object_bucket, object_name, data=cast(BinaryIO, tmp), length=size, content_type=ct)
            except S3Error as e:
                logger.error(f"put_object failed for '{object_name}' in object bucket: {e}")
                raise

        # Return strong, typed metadata after upload
        # MODIFIED: Use object_bucket
        st = self.client.stat_object(self.object_bucket, object_name)
        file_name = self._basename(object_name)

        return StoredObjectInfo(
            key=key,
            size=st.size if st.size is not None else size,
            file_name=file_name,
            content_type=st.content_type,
            modified=self._now_utc(st.last_modified),
            etag=st.etag,
        )

    def put_file(self, key: str, file_path: Path, *, content_type: str) -> StoredObjectInfo:
        """
        Store one existing local file at `key` with MinIO's direct file upload.

        Why this exists:
        - Large Parquet artifacts should be uploaded from disk without the extra
          Python-side spooling required by `put_object(...)`.

        How to use:
        - Pass the destination storage key and the local file path already
          materialized by the tabular processor.

        Example:
        - `store.put_file("tabular/data.parquet", Path("/tmp/data.parquet"), content_type="application/vnd.apache.parquet")`
        """
        object_name = self._normalize_key(key)
        try:
            ct = content_type or "application/octet-stream"
            self.client.fput_object(self.object_bucket, object_name, str(file_path), content_type=ct)
        except S3Error as e:
            logger.error(f"put_file failed for '{object_name}' in object bucket: {e}")
            raise

        st = self.client.stat_object(self.object_bucket, object_name)
        file_name = self._basename(object_name)
        return StoredObjectInfo(
            key=key,
            size=st.size if st.size is not None else file_path.stat().st_size,
            file_name=file_name,
            content_type=st.content_type,
            modified=self._now_utc(st.last_modified),
            etag=st.etag,
        )

    def get_object_stream(self, key: str, *, start: Optional[int] = None, length: Optional[int] = None) -> BinaryIO:
        object_name = self._normalize_key(key)
        try:
            # MODIFIED: Use object_bucket
            if start is None and length is None:
                resp = self.client.get_object(self.object_bucket, object_name)
            elif length is not None:
                resp = self.client.get_object(self.object_bucket, object_name, offset=start or 0, length=length)
            else:
                resp = self.client.get_object(self.object_bucket, object_name, offset=start or 0)
            return io.BufferedReader(_ResponseRaw(resp))
        except S3Error as e:
            if getattr(e, "code", "") in {"NoSuchKey", "NoSuchObject", "NoSuchBucket"}:
                raise FileNotFoundError(f"Object not found: {key}") from e
            raise

    def stat_object(self, key: str) -> StoredObjectInfo:
        object_name = self._normalize_key(key)
        try:
            # MODIFIED: Use object_bucket
            st = self.client.stat_object(self.object_bucket, object_name)
        except S3Error as e:
            if getattr(e, "code", "") in {"NoSuchKey", "NoSuchObject", "NoSuchBucket"}:
                raise FileNotFoundError(f"Object not found: {key}") from e
            raise

        file_name = self._basename(object_name)
        if st.size is None:
            raise RuntimeError(f"MinIO stat returned no size for '{object_name}'")

        return StoredObjectInfo(
            key=key,
            size=st.size,
            file_name=file_name,
            content_type=st.content_type,
            modified=self._now_utc(st.last_modified),
            etag=st.etag,
        )

    def list_objects(self, prefix: str) -> List[StoredObjectInfo]:
        prefix = self._normalize_key(prefix)
        try:
            # MODIFIED: Use object_bucket
            it = self.client.list_objects(self.object_bucket, prefix=prefix, recursive=True)
        except S3Error as e:
            raise RuntimeError(f"[CONTENT][MINIO] list_objects failed for prefix '{prefix}': {e}") from e

        items: List[StoredObjectInfo] = []
        for obj in it:
            if obj.object_name is None:
                continue
            items.append(
                StoredObjectInfo(
                    key=obj.object_name,
                    size=obj.size or 0,
                    file_name=self._basename(obj.object_name),
                    content_type=None,
                    modified=self._now_utc(obj.last_modified),
                    etag=None,
                )
            )
        return items

    def delete_object(self, key: str) -> None:
        object_name = self._normalize_key(key)
        try:
            # MODIFIED: Use object_bucket
            self.client.remove_object(self.object_bucket, object_name)
        except S3Error as e:
            if getattr(e, "code", "") in {"NoSuchKey", "NoSuchObject"}:
                raise FileNotFoundError(f"Object not found: {key}") from e
            raise

    def get_presigned_url(self, key: str, expires: timedelta = timedelta(hours=1)) -> str:
        """Generate a presigned URL for direct browser access to a MinIO object.

        Args:
            key: The object key (e.g., "teams/abc/banner-uuid.jpg")
            expires: URL expiration time (default: 1 hour)

        Returns:
            Presigned URL string

        Raises:
            FileNotFoundError: If object doesn't exist
            Exception: If presigned URL generation fails
        """
        object_name = self._normalize_key(key)

        try:
            url = self.public_client.presigned_get_object(
                self.object_bucket,
                object_name,
                expires=expires,
            )
            return url
        except S3Error as e:
            if getattr(e, "code", "") in {"NoSuchKey", "NoSuchObject", "NoSuchBucket"}:
                raise FileNotFoundError(f"Object not found: {key}") from e
            logger.error(f"[CONTENT][MINIO] Failed to generate presigned URL for {key}: {e}")
            raise

    def get_presigned_url_internal(self, key: str, expires: timedelta = timedelta(hours=1)) -> str:
        """
        Generate a presigned URL signed against the internal MinIO endpoint.

        Why this exists:
        - Backend runtimes running inside Kubernetes should read large objects
          through the cheapest internal route instead of the browser-facing
          ingress hostname.

        How to use:
        - Call from server-side code paths such as tabular DuckDB reads.

        Example:
        - `store.get_presigned_url_internal("tabular/data.parquet", expires=timedelta(hours=1))`
        """
        object_name = self._normalize_key(key)
        try:
            return self.client.presigned_get_object(
                self.object_bucket,
                object_name,
                expires=expires,
            )
        except S3Error as e:
            if getattr(e, "code", "") in {"NoSuchKey", "NoSuchObject", "NoSuchBucket"}:
                raise FileNotFoundError(f"Object not found: {key}") from e
            logger.error(f"[CONTENT][MINIO] Failed to generate internal presigned URL for {key}: {e}")
            raise
