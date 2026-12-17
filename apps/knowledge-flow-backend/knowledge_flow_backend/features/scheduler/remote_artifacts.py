# Copyright Thales 2026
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

import hashlib
import io
import shutil
import tarfile
from pathlib import Path
from typing import IO, Annotated, BinaryIO

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from knowledge_flow_backend.common.cancellation import raise_if_cancelled
from knowledge_flow_backend.common.remote_extraction import ExtractionLimits
from knowledge_flow_backend.features.scheduler.remote_protocol import CHUNK_BYTES, Digest, TransferLimitError, file_digest

MANIFEST_NAME = ".fred-extraction-manifest.json"
MANIFEST_LIMIT = 1024**2
PAX_LIMIT = 16 * 1024


class Artifact(BaseModel):
    """Portable description of one file in the extraction result."""

    model_config = ConfigDict(extra="forbid")

    path: Annotated[str, Field(min_length=1, max_length=1024)]
    size: int = Field(ge=0)
    sha256: Digest


MANIFEST = TypeAdapter(Annotated[list[Artifact], Field(max_length=2048)])


def verify_relative_path(path: str) -> None:
    """Accept only regular workspace names and reject traversal and aliases."""
    if path == MANIFEST_NAME or "\\" in path or any(ord(char) < 32 or ord(char) == 127 for char in path) or any(part in {"", ".", ".."} for part in path.split("/")):
        raise ValueError("Invalid extraction artifact path")


def pack_artifacts(output_dir: Path, destination: Path, limits: ExtractionLimits, *, workspace_bytes: int | None = None) -> str:
    """Create an uncompressed streaming bundle of bounded extraction files."""
    byte_limit = limits.max_result_bytes if workspace_bytes is None else min(workspace_bytes, limits.max_result_bytes)
    artifacts: list[Artifact] = []
    total = 0
    for path in output_dir.rglob("*"):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError("Extraction artifacts must be regular files")
        if path.is_dir():
            continue
        name = path.relative_to(output_dir).as_posix()
        verify_relative_path(name)
        size = path.stat().st_size
        total += size
        if total > byte_limit or len(artifacts) >= limits.max_artifacts:
            raise TransferLimitError("Extraction produced too many artifacts or bytes")
        artifacts.append(Artifact(path=name, size=size, sha256=file_digest(path)))
    artifacts.sort(key=lambda artifact: artifact.path)
    manifest = MANIFEST.dump_json(artifacts)
    if len(manifest) > MANIFEST_LIMIT:
        raise TransferLimitError("Extraction manifest is too large")
    headers = [tarfile.TarInfo(artifact.path) for artifact in artifacts]
    for header, artifact in zip(headers, artifacts, strict=True):
        header.size = artifact.size
    manifest_header = tarfile.TarInfo(MANIFEST_NAME)
    manifest_header.size = len(manifest)
    # Include metadata headers, block padding and the archive terminator.
    block_size = tarfile.BLOCKSIZE
    archive_size = 2 * block_size
    for header in [manifest_header, *headers]:
        archive_size += len(header.tobuf(tarfile.PAX_FORMAT)) + ((header.size + block_size - 1) // block_size) * block_size
    archive_size = ((archive_size + tarfile.RECORDSIZE - 1) // tarfile.RECORDSIZE) * tarfile.RECORDSIZE
    if archive_size > byte_limit:
        raise TransferLimitError("Extraction bundle is too large")
    with tarfile.open(destination, "w", format=tarfile.PAX_FORMAT) as archive:
        archive.addfile(manifest_header, io.BytesIO(manifest))
        for header in headers:
            with (output_dir / header.name).open("rb") as file:
                archive.addfile(header, file)
    return file_digest(destination)


def read_artifacts(bundle: Path, limits: ExtractionLimits, *, output_dir: Path | None = None) -> list[Artifact]:
    """Verify every entry and optionally restore files into an empty workspace."""
    if bundle.stat().st_size > limits.max_result_bytes:
        raise TransferLimitError("Extraction bundle is too large")
    _check_tar_headers(bundle, limits.max_artifacts + 1)
    with tarfile.open(bundle, "r:") as archive:
        header = archive.next()
        if header is None or header.name != MANIFEST_NAME or not header.isreg() or header.size > MANIFEST_LIMIT:
            raise ValueError("Extraction bundle has no valid manifest")
        with _member(archive, header) as contents:
            entries = MANIFEST.validate_json(contents.read(MANIFEST_LIMIT + 1))
        if len(entries) > limits.max_artifacts or sum(entry.size for entry in entries) > limits.max_result_bytes:
            raise TransferLimitError("Extraction manifest exceeds configured limits")
        paths = {entry.path for entry in entries}
        if len(paths) != len(entries):
            raise ValueError("Duplicate extraction artifact")
        for entry in entries:
            verify_relative_path(entry.path)
            if any(parent.as_posix() in paths for parent in Path(entry.path).parents):
                raise ValueError("Extraction artifact overlaps another file")
            member = archive.next()
            if member is None or member.name != entry.path or not member.isreg() or member.size != entry.size:
                raise ValueError("Extraction artifact does not match its manifest")
            with _member(archive, member) as contents:
                if output_dir is None:
                    digest = _copy_with_digest(contents)
                else:
                    path = output_dir / entry.path
                    path.parent.mkdir(parents=True, exist_ok=True)
                    with path.open("xb") as target:
                        digest = _copy_with_digest(contents, target)
            if digest != entry.sha256:
                raise ValueError("Invalid extraction artifact checksum")
        if archive.next() is not None:
            raise ValueError("Extraction bundle contains undeclared entries")
        return entries


def _check_tar_headers(bundle: Path, max_files: int) -> None:
    """Bound extended headers before tarfile reads their contents."""
    block_size = tarfile.BLOCKSIZE
    end = bundle.stat().st_size
    total_pax = 0
    pending_pax = False
    files = 0
    with bundle.open("rb") as source:
        while raw := source.read(block_size):
            raise_if_cancelled("remote artifact verification")
            if raw == bytes(block_size):
                return
            info = tarfile.TarInfo.frombuf(raw, "utf-8", "strict")
            if info.type == tarfile.XHDTYPE:
                total_pax += info.size
                if pending_pax or not 0 < info.size <= PAX_LIMIT or total_pax > MANIFEST_LIMIT:
                    raise TransferLimitError("Extraction archive metadata exceeds its limit")
                # Only a path extension is needed. A size override would defeat this scan.
                length, separator, path = source.read(info.size).partition(b" path=")
                if not separator or not length.isdigit() or int(length) != info.size or not path.endswith(b"\n") or b"\n" in path[:-1]:
                    raise ValueError("Invalid extraction archive path extension")
                source.seek(-info.size, io.SEEK_CUR)
                pending_pax = True
            elif info.type in {tarfile.REGTYPE, tarfile.AREGTYPE}:
                files += 1
                if files > max_files:
                    raise TransferLimitError("Too many extraction archive members")
                pending_pax = False
            else:
                raise ValueError("Extraction archive contains an unsupported member type")
            padding = ((info.size + block_size - 1) // block_size) * block_size
            if info.size < 0 or source.tell() + padding > end:
                raise ValueError("Extraction archive is truncated")
            source.seek(padding, io.SEEK_CUR)
    raise ValueError("Extraction archive has no terminator")


def _member(archive: tarfile.TarFile, entry: tarfile.TarInfo) -> IO[bytes]:
    """Open a validated regular member without applying archive attributes."""
    file = archive.extractfile(entry)
    if file is None:
        raise ValueError("Extraction artifact has no file contents")
    return file


def _copy_with_digest(source: IO[bytes], target: IO[bytes] | None = None, *, limit: int | None = None) -> str:
    """Restore a bounded regular member while verifying its checksum."""
    digest = hashlib.sha256()
    size = 0
    while chunk := source.read(CHUNK_BYTES):
        raise_if_cancelled("remote artifact restore")
        size += len(chunk)
        if limit is not None and size > limit:
            raise TransferLimitError("Staged extraction result exceeds its byte limit")
        digest.update(chunk)
        if target is not None:
            target.write(chunk)
    return digest.hexdigest()


def restore_bundle(source: BinaryIO, bundle: Path, *, digest: str, limits: ExtractionLimits, output_dir: Path) -> None:
    """Replace the activity's scratch output with the verified staged result."""
    with source, bundle.open("xb") as target:
        if _copy_with_digest(source, target, limit=limits.max_result_bytes) != digest:
            raise ValueError("Staged extraction result checksum mismatch")
    # A push input copy can also contain previews from a previous extraction.
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True)
    read_artifacts(bundle, limits, output_dir=output_dir)
