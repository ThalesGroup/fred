# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

from hashlib import sha256

import pytest
from fastapi import APIRouter, HTTPException
from fred_core.filesystem.structures import FilesystemResourceInfo, FilesystemResourceInfoResult

from knowledge_flow_backend.features.filesystem import mcp_fs_controller as controller


class Workspace:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}

    async def stat(self, user, path):
        if path not in self.files:
            raise FileNotFoundError(path)
        return FilesystemResourceInfoResult(path=path, type=FilesystemResourceInfo.FILE, size=len(self.files[path]), modified=None)

    async def read_bytes(self, user, path):
        return self.files[path]

    async def write_bytes(self, user, path, data):
        self.files[path] = data


@pytest.mark.asyncio
async def test_office_exports_copy_exact_bytes_into_the_branch_and_retry(monkeypatch):
    workspace = Workspace()
    monkeypatch.setattr(controller, "McpFilesystemService", lambda: workspace)
    filesystem = controller.McpFilesystemController(APIRouter())
    prefix = "/custom-kf/fs/download/"
    root = "teams/team/agents/agent/users/owner"
    deck = b"published deck"
    version = sha256(deck).hexdigest()
    source = f"{root}/outputs/source/office-versions/{version}/deck"
    target = "fork-17064879-8127-5719-8aa1-7f6ec3ad585a"
    output = f"{root}/outputs/{target}/office-versions/{version}/deck"
    workspace.files.update({f"{source}.pptx": deck, f"{source}.pdf": b"pdf preview"})
    hrefs = {f"{prefix}{source}.{ext}": f"{prefix}{source}.{ext}" for ext in ("pptx", "pdf")}
    body = controller._OfficeCopyRequest(owner="owner", team="team", agent="agent", target=target, hrefs=hrefs)
    links = await filesystem._copy_office_files(body, prefix)
    assert links == {f"{prefix}{source}.{ext}": f"{prefix}{output}.{ext}" for ext in ("pptx", "pdf")}
    del workspace.files[f"{source}.pptx"], workspace.files[f"{source}.pdf"]
    assert await filesystem._copy_office_files(body, prefix) == links
    assert workspace.files[f"{output}.pptx"] == deck
    assert workspace.files[f"{output}.pdf"] == b"pdf preview"

    deep = f"{prefix}{root}/.deep/child/outputs/source/office-versions/{version}/deck.pptx"
    with pytest.raises(HTTPException, match="invalid_office_version"):
        await filesystem._copy_office_files(body.model_copy(update={"hrefs": {deep: deep}}), prefix)
