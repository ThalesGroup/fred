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

import json
import tarfile
from pathlib import Path

from pydantic import TypeAdapter

from knowledge_flow_backend.common.cancellation import raise_if_cancelled
from knowledge_flow_backend.core.stores.content.base_content_store import BaseContentStore
from knowledge_flow_backend.features.scheduler.remote_artifacts import MANIFEST_LIMIT, Artifact, verify_relative_path
from knowledge_flow_backend.features.tabular.artifacts import TabularTableArtifactV1, build_tabular_table_object_key

TABLE_CONTENT_TYPE = "application/vnd.apache.parquet"
WORKBOOK_SUFFIXES = {".xls", ".xlsx", ".xlsm"}


class TableEntry(TabularTableArtifactV1):
    """Include the existing catalog's relative file path for base publication."""

    path: str


TABLES = TypeAdapter(list[TableEntry])


def publish_remote_tables(output_dir: Path, storage: BaseContentStore, artifacts_prefix: str, *, document_uid: str, source_revision: str) -> None:
    """Publish verified Parquet files to the same storage keys as local Excel."""
    catalog = output_dir / "tables.json"
    directory = output_dir / "parquet"
    if not catalog.exists() and not directory.exists():
        return
    with catalog.open("rb") as file:
        contents = file.read(MANIFEST_LIMIT + 1)
    files = {path.relative_to(output_dir).as_posix(): path.stat().st_size for path in directory.iterdir()} if directory.is_dir() else {}
    publications = _verify_catalog(contents, files, artifacts_prefix, document_uid=document_uid, source_revision=source_revision)
    for path, key in publications.items():
        raise_if_cancelled("remote spreadsheet publication")
        storage.put_file(key, output_dir / path, content_type=TABLE_CONTENT_TYPE)
    for path in publications:
        (output_dir / path).unlink()
    if directory.exists():
        directory.rmdir()


def verify_spreadsheet_bundle(bundle: Path, artifacts: list[Artifact], artifacts_prefix: str, *, document_uid: str, source_revision: str) -> None:
    """Check that the bundle's table references belong to this document."""
    files = {item.path: item.size for item in artifacts if item.path.startswith("parquet/")}
    if not files and all(item.path != "tables.json" for item in artifacts):
        return
    with tarfile.open(bundle, "r:") as archive:
        try:
            catalog = archive.extractfile("tables.json")
        except KeyError as error:
            raise ValueError("Missing extraction table catalog") from error
        if catalog is None:
            raise ValueError("Missing extraction table catalog")
        with catalog:
            _verify_catalog(catalog.read(MANIFEST_LIMIT + 1), files, artifacts_prefix, document_uid=document_uid, source_revision=source_revision)


def _verify_catalog(contents: bytes, files: dict[str, int], artifacts_prefix: str, *, document_uid: str, source_revision: str) -> dict[str, str]:
    if len(contents) > MANIFEST_LIMIT:
        raise ValueError("Remote spreadsheet catalog is too large")
    entries = json.loads(contents)
    if not isinstance(entries, list) or not all(isinstance(item, dict) for item in entries):
        raise ValueError("Invalid extraction table catalog")
    publications: dict[str, str] = {}
    for table in TABLES.validate_python([item for item in entries if item.get("object_key")]):
        verify_relative_path(table.path)
        path = Path(table.path)
        expected_key = build_tabular_table_object_key(artifacts_prefix=artifacts_prefix, document_uid=document_uid, source_revision=source_revision, table_file_name=path.name)
        if (
            path.parent != Path("parquet")
            or path.suffix != ".parquet"
            or table.path in publications
            or table.dataset_uid != document_uid
            or table.source_revision != source_revision
            or table.object_key != expected_key
            or files.get(table.path) != table.file_size_bytes
        ):
            raise ValueError("Remote spreadsheet table does not match the document revision")
        publications[table.path] = expected_key
    if publications.keys() != files.keys():
        raise ValueError("Extraction includes an undeclared spreadsheet file")
    return publications
