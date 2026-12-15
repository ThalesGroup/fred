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

"""The company image library: a ZIP prepared into a catalogue and a pack, listed
by ``list_images_in_folder`` without a folder and placed by its path."""

from __future__ import annotations

import hashlib
import io
import json
import zipfile
from types import SimpleNamespace
from typing import Any, Optional, cast
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from builder_decks import build_showcase_template
from deck_builders import png_bytes
from fred_capability_ppt_filler.builder import capability as capability_mod
from fred_capability_ppt_filler.builder import image_library as image_library_mod
from fred_capability_ppt_filler.builder import tools as tools_mod
from fred_capability_ppt_filler.builder.analysis import analyze_template
from fred_capability_ppt_filler.builder.capability import (
    PptBuilderCapability,
    PptBuilderConfig,
)
from fred_capability_ppt_filler.builder.image_library import (
    CATALOG_FILE,
    PACK_FILE,
    ImageCatalog,
    prepare_image_library,
)
from fred_capability_ppt_filler.builder.tools import (
    BUILD_TOOL_NAME,
    LIST_IMAGES_TOOL_NAME,
    PLATFORM_IMAGES_KEY,
    build_builder_tools,
    build_list_images_tool,
)
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
)
from fred_sdk.contracts.capability.preparation import (
    PreparationAsset,
    PreparationAssetReader,
    PreparationContext,
    PreparationWork,
)
from fred_sdk.contracts.runtime import RuntimeServices
from langchain_core.messages import HumanMessage
from port_fakes import FakeWorkspace
from pptx import Presentation
from pptx.shapes.autoshape import Shape
from pptx.shapes.picture import Picture
from story_tools import answered


def _jpeg() -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (8, 4), "blue").save(buffer, format="JPEG")
    return buffer.getvalue()


def _zip(entries: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in entries.items():
            archive.writestr(name, content)
    return buffer.getvalue()


LIBRARY = _zip(
    {
        "pictos/securite.png": png_bytes(20, 10),
        "logo.jpg": _jpeg(),
        "pictos/securite.jpeg": _jpeg(),
        "pictos/faux.png": b"not a picture",
        "notes.txt": b"hello",
        "__MACOSX/pictos/._securite.png": b"junk",
    }
)


def test_a_zip_becomes_a_catalogue_and_a_pack_with_a_report():
    catalog, packs = prepare_image_library(LIBRARY)
    assert [(i.path, i.category) for i in catalog.images] == [
        ("pictos/securite", "pictos"),
        ("logo", None),
    ]
    assert (catalog.images[0].width, catalog.images[0].height) == (20, 10)
    rejected = {r.name: r.reason for r in catalog.rejected}
    assert set(rejected) == {"pictos/securite.jpeg", "pictos/faux.png", "notes.txt"}
    assert "same path" in rejected["pictos/securite.jpeg"]
    assert catalog.rejected_count == 3
    with zipfile.ZipFile(io.BytesIO(packs[PACK_FILE])) as archive:
        assert archive.read(catalog.images[0].member) == png_bytes(20, 10)


def test_an_unreadable_zip_is_refused():
    with pytest.raises(ValueError, match="not a readable ZIP"):
        prepare_image_library(b"not a zip")


class _Artifacts:
    def __init__(self) -> None:
        self.data: dict[str, bytes] = {}

    async def write(self, path: str, content: bytes) -> None:
        self.data[path] = content

    async def read(self, path: str) -> bytes:
        return self.data[path]

    async def delete(self, path: str) -> None:
        self.data.pop(path, None)


def _work(content: bytes) -> tuple[PreparationWork, Any]:
    asset_id = uuid4()
    work = PreparationWork(
        preparation_id=uuid4(),
        owner_kind="platform",
        owner_id="platform:x",
        runtime_id="fred-agents",
        capability_id="ppt_builder",
        input_revision="r1",
        rules_version="1",
        attempt=1,
        assets=(
            PreparationAsset(
                asset_id=asset_id,
                slot_key="images",
                filename="pictos.zip",
                sha256="0" * 64,
                size=len(content),
            ),
        ),
    )
    return work, SimpleNamespace(read=AsyncMock(return_value=content))


@pytest.mark.asyncio
async def test_prepare_writes_the_catalogue_and_the_pack():
    work, assets = _work(LIBRARY)
    artifacts = _Artifacts()
    result = await PptBuilderCapability().prepare(
        PreparationContext(work=work, assets=assets, artifacts=artifacts)
    )
    prefix = f"capability-results/{work.preparation_id}/1/"
    assert result.reference == prefix + CATALOG_FILE
    assert result.summary == "Prepared 2 images, 3 files ignored"
    assert set(artifacts.data) == {prefix + CATALOG_FILE, prefix + PACK_FILE}
    catalog = ImageCatalog.model_validate_json(artifacts.data[result.reference])
    assert len(catalog.images) == 2


@pytest.mark.asyncio
async def test_platform_rejection_keeps_the_ignored_file_report():
    work, assets = _work(_zip({"notes.txt": b"hello"}))
    artifacts = _Artifacts()
    result = await PptBuilderCapability().prepare(
        PreparationContext(work=work, assets=assets, artifacts=artifacts)
    )
    assert (
        result.failure_detail
        == "The image library holds no usable JPEG, PNG or SVG image"
    )
    catalog = ImageCatalog.model_validate_json(artifacts.data[result.reference])
    assert [entry.name for entry in catalog.rejected] == ["notes.txt"]
    assert list(artifacts.data) == [result.reference]


@pytest.mark.asyncio
async def test_an_unreadable_agent_zip_leaves_its_valid_template_ready(monkeypatch):
    template = build_showcase_template()
    work, _ = _work(b"an incomplete archive")
    template_asset = PreparationAsset(
        asset_id=uuid4(),
        slot_key="template",
        filename="template.pptx",
        sha256=hashlib.sha256(template).hexdigest(),
        size=len(template),
    )
    work = work.model_copy(
        update={
            "owner_kind": "agent",
            "assets": (template_asset, *work.assets),
            "config": {"use_vision": False},
        }
    )
    assets = SimpleNamespace(
        read=AsyncMock(side_effect=[b"an incomplete archive", template])
    )
    artifacts = _Artifacts()
    monkeypatch.setattr(
        capability_mod, "convert_office_bytes_to_pdf", AsyncMock(return_value=None)
    )
    result = await PptBuilderCapability().prepare(
        PreparationContext(
            work=work, assets=cast(PreparationAssetReader, assets), artifacts=artifacts
        )
    )

    assert result.reference.endswith("inventory.json")
    assert result.failure_detail is None
    catalog = ImageCatalog.model_validate_json(
        artifacts.data[result.reference.replace("inventory.json", CATALOG_FILE)]
    )
    assert catalog.error == "The image library is not a readable ZIP file"


class _Bound:
    """The turn's ``PreparationArtifactsPort`` with the platform library published."""

    def __init__(
        self, key: str = PLATFORM_IMAGES_KEY, library: bytes = LIBRARY
    ) -> None:
        self.key = key
        catalog, packs = prepare_image_library(library)
        self.files = {CATALOG_FILE: catalog.model_dump_json().encode(), **packs}
        self.reads: list[str] = []

    def has_result(self, capability_id: str) -> bool:
        return capability_id == self.key

    def settings(self, capability_id: str) -> dict[str, object]:
        return {}

    async def read_result(self, capability_id: str) -> Optional[bytes]:
        return None

    async def read_sibling(self, capability_id: str, filename: str) -> Optional[bytes]:
        assert capability_id == self.key
        self.reads.append(filename)
        return self.files[filename]


def _ctx(
    bound: _Bound,
    *,
    own_template: bool = False,
    own_images: bool = False,
    validate_plan: bool = False,
    workspace=None,
):
    return CapabilityContext(
        identity=CapabilityIdentity(
            user_id="u-1",
            session_id="sess-1",
            agent_instance_id="00000000-0000-4000-8000-000000000009",
        ),
        config=PptBuilderConfig(
            template_sha256="a" * 64 if own_template else None,
            images_sha256="b" * 64 if own_images else None,
            validate_plan=validate_plan,
        ),
        turn_options=EmptyModel(),
        services=RuntimeServices(
            preparation_artifacts=cast(Any, bound),
            workspace_fs=workspace if workspace is not None else FakeWorkspace(),
        ),
    )


@pytest.mark.asyncio
async def test_list_images_without_a_folder_returns_the_catalogue():
    bound = _Bound()
    listed = await cast(Any, build_list_images_tool(_ctx(bound))).coroutine()
    assert listed == (
        '[{"path": "pictos/securite", "category": "pictos"}, {"path": "logo"}]'
    )
    # The pack is read only when a deck places an image.
    assert bound.reads == [CATALOG_FILE]


@pytest.mark.asyncio
async def test_lookup_reads_only_the_requested_pack(monkeypatch):
    first, second = png_bytes(20, 10), png_bytes(20, 11)
    monkeypatch.setattr(
        image_library_mod, "_PACK_TARGET_BYTES", max(len(first), len(second))
    )
    bound = _Bound(library=_zip({"first.png": first, "second.png": second}))
    library = image_library_mod.ImageLibrary(bound, PLATFORM_IMAGES_KEY)

    wanted = await library.lookup({"second"})
    assert await library.read(wanted) == {"second": second}
    assert bound.reads == [CATALOG_FILE, wanted["second"].pack]
    assert wanted["second"].pack != PACK_FILE


@pytest.mark.asyncio
async def test_an_agent_with_its_own_template_gets_no_platform_image():
    tool = cast(Any, build_list_images_tool(_ctx(_Bound(), own_template=True)))
    assert "No company image library" in await tool.coroutine(folder=" / ")


@pytest.mark.asyncio
async def test_build_places_a_library_image_by_its_path(monkeypatch):
    async def _no_pdf(_bytes: bytes, *, suffix: str, **_options):
        return None

    monkeypatch.setattr(tools_mod, "convert_office_bytes_to_pdf", _no_pdf)
    template = build_showcase_template()
    inventory = analyze_template(template).inventory
    assert inventory is not None
    workspace = FakeWorkspace()
    bound = _Bound()

    async def load() -> bytes:
        return template

    tools = {
        t.name: cast(Any, t)
        for t in build_builder_tools(_ctx(bound, workspace=workspace), load, inventory)
    }
    assert LIST_IMAGES_TOOL_NAME in tools
    text, result = await tools[BUILD_TOOL_NAME].coroutine(
        slides=[
            {"title": "Kick-off", "subtitle": "Team"},
            {"title": "Safety first", "image": "Pictos/Securite.png"},
        ]
    )
    assert not result.is_error, text
    assert "image '" not in text
    assert bound.reads == [CATALOG_FILE, PACK_FILE]
    deck = Presentation(io.BytesIO(workspace.writes[-1]["content"]))
    pictures = [
        shape
        for slide in deck.slides
        for shape in slide.shapes
        if isinstance(shape, Picture)
    ]
    assert pictures


@pytest.mark.asyncio
@pytest.mark.parametrize("validate_plan", [False, True])
async def test_build_continues_an_image_only_slide_that_exceeds_its_picture_slots(
    monkeypatch,
    validate_plan: bool,
):
    async def _no_pdf(_bytes: bytes, *, suffix: str, **_options):
        return None

    monkeypatch.setattr(tools_mod, "convert_office_bytes_to_pdf", _no_pdf)
    template = build_showcase_template()
    inventory = analyze_template(template).inventory
    assert inventory is not None
    images = {f"pictos/icon-{i}.png": png_bytes(20 + i, 10) for i in range(5)}
    illustration = png_bytes(40, 20)
    workspace = FakeWorkspace()
    bound = _Bound(library=_zip({**images, "site.png": illustration}))
    ctx = _ctx(bound, workspace=workspace, validate_plan=validate_plan)

    async def load() -> bytes:
        return template

    build = cast(Any, build_builder_tools(ctx, load, inventory)[0])
    text, result = await build.coroutine(
        slides=[
            {"kind": "cover", "title": "Image library", "subtitle": "Examples"},
            {
                "kind": "image_text",
                "title": "Pictograms (1/2)",
                "image": "pictos/icon-0",
                "images": [path.removesuffix(".png") for path in images],
            },
            {"kind": "image_text", "title": "Illustration", "image": "site"},
        ]
    )
    if validate_plan:
        assert json.loads(text.splitlines()[-1])["slides"] == 7
        assert "7. image_text — Illustration" in text
        assert not workspace.writes
        history = answered(text) + [
            HumanMessage(content="OK, build it with the site title")
        ]
        build = cast(
            Any, build_builder_tools(ctx, load, inventory, history=lambda: history)[0]
        )
    else:
        assert not result.is_error, text
        assert "its 5 images continue on 4 more" in text
        build = cast(Any, build_builder_tools(ctx, load, inventory)[0])
    text, result = await build.coroutine(
        changes=[{"op": "edit", "slide": 7, "field": "title", "value": "The site"}]
    )
    assert not result.is_error, text
    deck = Presentation(io.BytesIO(workspace.writes[-1]["content"]))
    for slide in list(deck.slides)[1:6]:
        assert "Pictograms (1/2)" in [
            shape.text for shape in slide.shapes if isinstance(shape, Shape)
        ]
    assert "The site" in [
        shape.text for shape in deck.slides[6].shapes if isinstance(shape, Shape)
    ]
    pictures = [
        [shape.image.blob for shape in slide.shapes if isinstance(shape, Picture)]
        for slide in deck.slides
    ]
    assert [slide for slide in pictures if slide] == [
        [picture] for picture in (*images.values(), illustration)
    ]


def test_an_svg_is_sanitised_and_rasterised_with_its_source_kept():
    svg = (
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20" onload="x()">'
        b'<script>alert(1)</script><image href="http://evil/x.png"/>'
        b'<rect width="10" height="20" fill="red"/></svg>'
    )
    entries = {
        "pictos/alerte.svg": svg,
        "long.svg": svg.replace(b"0 0 10 20", b"0 0 1 99"),
    }
    catalog, packs = prepare_image_library(_zip(entries))
    (image,) = catalog.images
    assert (image.path, image.width, image.height) == ("pictos/alerte", 512, 1024)
    assert [r.name for r in catalog.rejected] == ["long.svg"]
    with zipfile.ZipFile(io.BytesIO(packs[image.pack])) as archive:
        assert archive.read(image.member).startswith(b"\x89PNG")
        source = archive.read(cast(str, image.source))
    assert b"script" not in source and b"onload" not in source and b"evil" not in source


def test_svg_keeps_local_quoted_gradients_and_fits_its_viewport():
    from PIL import Image

    svg = b"""<svg xmlns="http://www.w3.org/2000/svg" width="50" height="100" viewBox="0 0 100 50">
      <defs><linearGradient id="brand"><stop offset="0" stop-color="red"/></linearGradient></defs>
      <rect width="100" height="50" fill="url('#brand')"/></svg>"""
    catalog, packs = prepare_image_library(_zip({"brand.svg": svg}))
    (entry,) = catalog.images
    assert (entry.width, entry.height) == (512, 1024)
    with zipfile.ZipFile(io.BytesIO(packs[entry.pack])) as pack:
        with Image.open(io.BytesIO(pack.read(entry.member))) as rendered:
            assert rendered.convert("RGB").getpixel((256, 512)) == (255, 0, 0)


def test_truncated_jpeg_is_reported():
    catalog, _ = prepare_image_library(_zip({"photo.jpg": _jpeg()[:-10]}))
    assert not catalog.images
    assert [entry.name for entry in catalog.rejected] == ["photo.jpg"]


def test_invalid_png_end_chunk_is_reported():
    png = png_bytes(20, 10)
    catalog, _ = prepare_image_library(_zip({"picture.png": png[:-1] + b"\x00"}))
    assert not catalog.images
    assert [entry.name for entry in catalog.rejected] == ["picture.png"]


@pytest.mark.asyncio
async def test_the_agent_s_own_library_wins_even_with_its_own_template():
    bound = _Bound(key="ppt_builder")
    ctx = _ctx(bound, own_template=True, own_images=True)
    assert "pictos/securite" in await cast(Any, build_list_images_tool(ctx)).coroutine()


@pytest.mark.asyncio
async def test_an_agent_save_with_only_a_zip_activates_its_preparation():
    from fred_sdk.contracts.capability import SaveContext
    from fred_sdk.contracts.capability.manifest import UploadedFile

    stored = await PptBuilderCapability().validate_config(
        PptBuilderConfig(use_vision=False),
        {"images": [UploadedFile(filename="pictos.zip", content=LIBRARY)]},
        SaveContext(
            identity=CapabilityIdentity(user_id="u", agent_instance_id=str(uuid4())),
            services=RuntimeServices(),
            preparation_enabled=True,
        ),
    )
    dumped = stored.model_dump(mode="json")
    assert dumped["images_sha256"] and dumped["prepared_inputs"] is True
    assert dumped["template_sha256"] is None


@pytest.mark.asyncio
async def test_an_agent_s_removed_template_is_not_analysed_again():
    work, assets = _work(LIBRARY)
    template = PreparationAsset(
        asset_id=uuid4(),
        slot_key="template",
        filename="t.pptx",
        sha256="1" * 64,
        size=1,
    )
    work = work.model_copy(
        update={
            "owner_kind": "agent",
            "assets": (template, *work.assets),
            "config": {"template_sha256": None},
        }
    )
    result = await PptBuilderCapability().prepare(
        PreparationContext(work=work, assets=assets, artifacts=_Artifacts())
    )
    assert result.reference.endswith(CATALOG_FILE)


@pytest.mark.asyncio
async def test_a_large_library_lists_a_page_and_is_searched_by_keyword(monkeypatch):
    monkeypatch.setattr(tools_mod, "MAX_LISTED_IMAGES", 1)
    tool = cast(Any, build_list_images_tool(_ctx(_Bound())))
    page = json.loads(await tool.coroutine())
    assert (page["total"], page["categories"]) == (2, {".": 1, "pictos": 1})
    assert len(page["images"]) == 1 and "query" in page["note"]
    # One crowded category still lists paths: never a dead end.
    assert await tool.coroutine(query="Sécurité") == (
        '[{"path": "pictos/securite", "category": "pictos"}]'
    )
    assert await tool.coroutine(category=".") == '[{"path": "logo"}]'
    assert "No image matches" in await tool.coroutine(query="cadenas")


def _rgba_square(alpha: int = 0, color: tuple[int, int, int] = (0, 0, 0)) -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGBA", (40, 40), (*color, alpha)).save(buffer, format="PNG")
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("name", "picture", "whole"),
    [
        ("picto.png", _rgba_square(), True),
        ("photo.jpg", _jpeg(), False),
        ("opaque.png", _rgba_square(255), False),
    ],
)
@pytest.mark.asyncio
async def test_a_pictogram_is_fitted_whole_and_a_photo_fills_its_frame(
    monkeypatch, name: str, picture: bytes, whole: bool
):
    async def _no_pdf(_bytes: bytes, *, suffix: str, **_options):
        return None

    monkeypatch.setattr(tools_mod, "convert_office_bytes_to_pdf", _no_pdf)
    template = build_showcase_template()
    inventory = analyze_template(template).inventory
    assert inventory is not None
    workspace = FakeWorkspace()
    bound = _Bound(library=_zip({name: picture}))

    async def load() -> bytes:
        return template

    tools = {
        t.name: cast(Any, t)
        for t in build_builder_tools(_ctx(bound, workspace=workspace), load, inventory)
    }
    text, result = await tools[BUILD_TOOL_NAME].coroutine(
        slides=[
            {"title": "Kick-off", "subtitle": "Team"},
            {"title": "Safe", "image": name},
        ]
    )
    assert not result.is_error, text
    deck = Presentation(io.BytesIO(workspace.writes[-1]["content"]))
    (shape,) = [s for sl in deck.slides for s in sl.shapes if isinstance(s, Picture)]
    cropped = any(
        (shape.crop_left, shape.crop_right, shape.crop_top, shape.crop_bottom)
    )
    assert cropped is not whole
    if whole:
        assert abs(shape.width - shape.height) <= 1


@pytest.mark.asyncio
async def test_edit_keeps_library_picture_after_a_replacement(monkeypatch):
    from PIL import Image

    monkeypatch.setattr(
        tools_mod, "convert_office_bytes_to_pdf", AsyncMock(return_value=None)
    )
    template = build_showcase_template()
    inventory = analyze_template(template).inventory
    assert inventory is not None
    workspace = FakeWorkspace()

    async def load() -> bytes:
        return template

    def build(color: tuple[int, int, int]):
        bound = _Bound(library=_zip({"logo.png": _rgba_square(255, color)}))
        return next(
            cast(Any, tool).coroutine
            for tool in build_builder_tools(
                _ctx(bound, workspace=workspace), load, inventory
            )
            if tool.name == BUILD_TOOL_NAME
        )

    text, result = await build((255, 0, 0))(
        slides=[
            {"title": "Kick-off", "subtitle": "Team"},
            {"title": "Safe", "image": "logo"},
        ],
    )
    assert not result.is_error, text
    text, result = await build((0, 0, 255))(
        changes=[{"op": "edit", "slide": 1, "field": "title", "value": "New title"}],
    )
    assert not result.is_error, text
    deck = Presentation(io.BytesIO(workspace.writes[-1]["content"]))
    (shape,) = [
        shape
        for slide in deck.slides
        for shape in slide.shapes
        if isinstance(shape, Picture)
    ]
    with Image.open(io.BytesIO(shape.image.blob)) as image:
        assert image.convert("RGB").getpixel((0, 0)) == (255, 0, 0)
