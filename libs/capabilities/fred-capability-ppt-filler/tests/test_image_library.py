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

"""The image library: a ZIP prepared into a catalogue and a pack, described by
vision, searched by ``search_presentation_images`` and placed by its id."""

from __future__ import annotations

import dataclasses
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
from fred_capability_ppt_filler.builder import image_library as library_mod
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
    LibraryImage,
    describe_images,
    image_id,
    prepare_image_library,
    search,
)
from fred_capability_ppt_filler.builder.tools import (
    BUILD_TOOL_NAME,
    LIST_IMAGES_TOOL_NAME,
    PLATFORM_IMAGES_KEY,
    SEARCH_IMAGES_TOOL_NAME,
    build_builder_tools,
    build_image_tools,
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


@pytest.fixture(autouse=True)
def _no_retry_pause(monkeypatch):
    """One immediate retry: the real pauses wait out a provider quota."""
    monkeypatch.setattr(library_mod, "DESCRIBE_RETRY_DELAYS", (0.0,))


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
    assert [i.path for i in catalog.images] == ["pictos/securite", "logo"]
    assert catalog.images[0].id == image_id("Pictos/Securite") != catalog.images[1].id
    assert catalog.images[0].id.startswith("img_")
    assert (catalog.images[0].width, catalog.images[0].height) == (20, 10)
    # The JPEG of securite is another format of the same image: not an error.
    assert {r.name for r in catalog.rejected} == {"pictos/faux.png", "notes.txt"}
    assert catalog.rejected_count == 2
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
    assert result.summary == "Prepared 2 images, 2 files ignored"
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
        == "The image library holds no usable JPEG, PNG, SVG, WebP or GIF image"
    )
    catalog = ImageCatalog.model_validate_json(artifacts.data[result.reference])
    assert [entry.name for entry in catalog.rejected] == ["notes.txt"]
    assert catalog.error_code == "no_usable_image"
    assert list(artifacts.data) == [result.reference]


@pytest.mark.asyncio
async def test_an_unreadable_platform_zip_reports_a_translatable_code():
    work, assets = _work(b"not a zip")
    artifacts = _Artifacts()
    result = await PptBuilderCapability().prepare(
        PreparationContext(work=work, assets=assets, artifacts=artifacts)
    )
    assert result.failure_detail
    catalog = ImageCatalog.model_validate_json(artifacts.data[result.reference])
    assert catalog.error_code == "unreadable_zip"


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
        self,
        key: str = PLATFORM_IMAGES_KEY,
        library: bytes = LIBRARY,
        descriptions: Optional[dict[str, tuple[str, list[str]]]] = None,
    ) -> None:
        self.key = key
        catalog, packs = prepare_image_library(library)
        for image in catalog.images:
            if image.path in (descriptions or {}):
                image.description, image.keywords = (descriptions or {})[image.path]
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


def _search_tool(ctx) -> Any:
    tools = {t.name: cast(Any, t) for t in build_image_tools(ctx)}
    assert LIST_IMAGES_TOOL_NAME in tools
    return tools.get(SEARCH_IMAGES_TOOL_NAME)


DESCRIBED = {
    "pictos/securite": ("A padlock pictogram.", ["cadenas", "padlock", "sécurité"]),
    "logo": ("A blue rectangle logo.", ["logo", "bleu", "blue"]),
}


@pytest.mark.asyncio
async def test_search_finds_an_image_by_its_description_not_only_its_name():
    bound = _Bound(descriptions=DESCRIBED)
    found = json.loads(await _search_tool(_ctx(bound)).coroutine(query="Cadenas"))
    assert found == [
        {
            "id": image_id("pictos/securite"),
            "name": "pictos/securite",
            "description": "A padlock pictogram.",
        }
    ]
    # The pack is read only when a deck places an image.
    assert bound.reads == [CATALOG_FILE]


@pytest.mark.asyncio
async def test_search_without_a_match_says_so_and_forbids_made_up_ids():
    answer = await _search_tool(_ctx(_Bound())).coroutine(query="drapeau belge")
    assert "No image matches" in answer and "never make up" in answer
    assert "tell the user" in answer


def test_search_ranks_the_name_first_and_ignores_short_words():
    images = [
        LibraryImage(path="other", member="1", width=1, height=1, description="a flag"),
        LibraryImage(path="flags/belgium", member="2", width=1, height=1),
        LibraryImage(
            path="x", member="3", width=1, height=1, keywords=["drapeau", "belge"]
        ),
    ]
    assert [i.path for i in search(images, "flag of belgium")] == ["flags/belgium"]
    assert [i.path for i in search(images[:1], "flag")] == ["other"]
    assert [i.path for i in search(images, "le drapeau belge")] == ["x"]
    assert search(images, "de la") == []


def test_search_matches_whole_words_and_plurals_only():
    images = [
        LibraryImage(path="maps/carte", member="1", width=1, height=1),
        LibraryImage(path="icons/cars", member="2", width=1, height=1),
    ]
    assert [i.path for i in search(images, "car")] == ["icons/cars"]


def test_search_drops_results_far_below_the_best_match():
    images = [
        LibraryImage(path="home office", member="1", width=1, height=1),
        LibraryImage(path="office chair", member="2", width=1, height=1),
        LibraryImage(path="x", member="3", width=1, height=1, description="home"),
    ]
    assert [i.path for i in search(images, "home office")] == [
        "home office",
        "office chair",
    ]


@pytest.mark.asyncio
async def test_lookup_reads_only_the_requested_pack(monkeypatch):
    first, second = png_bytes(20, 10), png_bytes(20, 11)
    monkeypatch.setattr(library_mod, "_PACK_TARGET_BYTES", max(len(first), len(second)))
    bound = _Bound(library=_zip({"first.png": first, "second.png": second}))
    library = library_mod.ImageLibrary(bound, PLATFORM_IMAGES_KEY)

    key = image_id("second")
    wanted = await library.lookup({key})
    assert await library.read(wanted) == {key: second}
    assert bound.reads == [CATALOG_FILE, wanted[key].pack]
    assert wanted[key].pack != PACK_FILE


@pytest.mark.asyncio
async def test_an_agent_with_its_own_template_gets_no_platform_image():
    assert _search_tool(_ctx(_Bound(), own_template=True)) is None


@pytest.mark.asyncio
async def test_build_places_a_library_image_by_its_id(monkeypatch):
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
    assert {LIST_IMAGES_TOOL_NAME, SEARCH_IMAGES_TOOL_NAME} <= tools.keys()
    text, result = await tools[BUILD_TOOL_NAME].coroutine(
        slides=[
            {"title": "Kick-off", "subtitle": "Team"},
            {"title": "Safety first", "image": image_id("pictos/securite").upper()},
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
async def test_an_unreadable_pack_leaves_its_image_out_without_asking_a_search(
    monkeypatch,
):
    async def _no_pdf(_bytes: bytes, *, suffix: str, **_options):
        return None

    monkeypatch.setattr(tools_mod, "convert_office_bytes_to_pdf", _no_pdf)
    template = build_showcase_template()
    inventory = analyze_template(template).inventory
    assert inventory is not None
    workspace = FakeWorkspace()
    bound = _Bound()
    del bound.files[PACK_FILE]

    async def load() -> bytes:
        return template

    tools = {
        t.name: cast(Any, t)
        for t in build_builder_tools(_ctx(bound, workspace=workspace), load, inventory)
    }
    text, _ = await tools[BUILD_TOOL_NAME].coroutine(
        slides=[
            {"title": "Kick-off", "subtitle": "Team"},
            {"title": "Safety first", "image": image_id("pictos/securite")},
        ]
    )
    assert "not an image id" not in text
    assert workspace.writes, text


def _http_error(status: int) -> Exception:
    error = RuntimeError(f"HTTP {status}")
    error.response = SimpleNamespace(status_code=status)  # type: ignore[attr-defined]
    return error


async def _build_with_document_error(monkeypatch, error: Exception):
    async def _no_pdf(_bytes: bytes, *, suffix: str, **_options):
        return None

    monkeypatch.setattr(tools_mod, "convert_office_bytes_to_pdf", _no_pdf)
    template = build_showcase_template()
    inventory = analyze_template(template).inventory
    assert inventory is not None
    workspace = FakeWorkspace()
    ctx = _ctx(_Bound(), workspace=workspace)
    documents = SimpleNamespace(fetch_raw=AsyncMock(side_effect=error))
    ctx = dataclasses.replace(
        ctx,
        services=dataclasses.replace(ctx.services, document_content=documents),
    )

    async def load() -> bytes:
        return template

    tools = {t.name: cast(Any, t) for t in build_builder_tools(ctx, load, inventory)}
    text, _ = await tools[BUILD_TOOL_NAME].coroutine(
        slides=[
            {"title": "Kick-off", "subtitle": "Team"},
            {"title": "Safety first", "image": "team-picture-belgian-flag"},
        ]
    )
    return text, workspace


@pytest.mark.asyncio
@pytest.mark.parametrize("error", [TimeoutError("slow"), _http_error(503)])
async def test_a_document_that_fails_to_load_is_left_out_without_a_search(
    monkeypatch, error
):
    text, workspace = await _build_with_document_error(monkeypatch, error)
    assert "not an image id" not in text
    assert "could not be loaded right now and was left out" in text
    assert workspace.writes, text


@pytest.mark.asyncio
async def test_a_refused_document_id_asks_for_a_search(monkeypatch):
    text, workspace = await _build_with_document_error(monkeypatch, _http_error(403))
    assert "is not an image id" in text
    assert not workspace.writes


@pytest.mark.asyncio
async def test_an_unreadable_catalogue_never_sends_library_ids_as_documents(
    monkeypatch,
):
    async def _no_pdf(_bytes: bytes, *, suffix: str, **_options):
        return None

    monkeypatch.setattr(tools_mod, "convert_office_bytes_to_pdf", _no_pdf)
    template = build_showcase_template()
    inventory = analyze_template(template).inventory
    assert inventory is not None
    workspace = FakeWorkspace()
    bound = _Bound()
    del bound.files[CATALOG_FILE]
    ctx = _ctx(bound, workspace=workspace)
    documents = SimpleNamespace(fetch_raw=AsyncMock(side_effect=LookupError("none")))
    ctx = dataclasses.replace(
        ctx,
        services=dataclasses.replace(ctx.services, document_content=documents),
    )

    async def load() -> bytes:
        return template

    tools = {t.name: cast(Any, t) for t in build_builder_tools(ctx, load, inventory)}
    text, _ = await tools[BUILD_TOOL_NAME].coroutine(
        slides=[
            {"title": "Kick-off", "subtitle": "Team"},
            {"title": "Safety first", "image": image_id("pictos/securite")},
        ]
    )
    assert "not an image id" not in text
    assert "could not be loaded right now and was left out" in text
    assert workspace.writes, text
    documents.fetch_raw.assert_not_called()


@pytest.mark.asyncio
async def test_words_in_place_of_an_image_id_ask_for_a_search_once(monkeypatch):
    async def _no_pdf(_bytes: bytes, *, suffix: str, **_options):
        return None

    monkeypatch.setattr(tools_mod, "convert_office_bytes_to_pdf", _no_pdf)
    template = build_showcase_template()
    inventory = analyze_template(template).inventory
    assert inventory is not None
    workspace = FakeWorkspace()
    ctx = _ctx(_Bound(), workspace=workspace)
    documents = SimpleNamespace(fetch_raw=AsyncMock(side_effect=LookupError("none")))
    ctx = dataclasses.replace(
        ctx,
        services=dataclasses.replace(ctx.services, document_content=documents),
    )

    async def load() -> bytes:
        return template

    tools = {t.name: cast(Any, t) for t in build_builder_tools(ctx, load, inventory)}
    slides = [
        {"title": "Kick-off", "subtitle": "Team"},
        {"title": "Safety first", "image": "lock icon"},
    ]
    text, _ = await tools[BUILD_TOOL_NAME].coroutine(slides=slides)
    assert text.startswith("No deck was built: 'lock icon' is not an image id.")
    assert "search_presentation_images" in text and not workspace.writes

    text, result = await tools[BUILD_TOOL_NAME].coroutine(slides=slides)
    assert not result.is_error, text
    assert "image 'lock icon' is not a usable image and was left out" in text
    assert workspace.writes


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
                "image": image_id("pictos/icon-0"),
                "images": [image_id(path.removesuffix(".png")) for path in images],
            },
            {"kind": "image_text", "title": "Illustration", "image": image_id("site")},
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
    assert "pictos/securite" in await _search_tool(ctx).coroutine(query="securite")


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


class _Vision:
    """A vision port that describes each picture from the prompt's file name."""

    def __init__(self, fail: str = "") -> None:
        self.fail = fail
        self.calls = 0

    async def available(self) -> bool:
        return True

    async def describe(self, image: bytes, prompt: str) -> str:
        self.calls += 1
        assert image.startswith(b"\xff\xd8")  # a JPEG on white
        if self.fail and self.fail in prompt:
            raise RuntimeError("provider down")
        name = prompt.split("'")[1]
        return f'Sure: {{"description": "About {name}.", "keywords": ["Cadenas", "cadenas", " "]}}'


@pytest.mark.asyncio
async def test_vision_describes_each_image_and_a_failure_costs_only_that_one():
    catalog, pack = prepare_image_library(LIBRARY)
    vision = _Vision(fail="logo")
    assert await describe_images(catalog, pack, cast(Any, vision)) == 1
    securite, logo = catalog.images
    assert (securite.description, securite.keywords) == (
        "About pictos/securite.",
        ["cadenas"],
    )
    assert (logo.description, logo.keywords) == (None, [])
    assert vision.calls == 3  # the failing one is tried again once


@pytest.mark.asyncio
async def test_prepare_stores_the_descriptions_unless_vision_is_turned_off():
    work, assets = _work(LIBRARY)
    artifacts = _Artifacts()
    result = await PptBuilderCapability().prepare(
        PreparationContext(
            work=work, assets=assets, artifacts=artifacts, vision=cast(Any, _Vision())
        )
    )
    assert result.summary == "Prepared 2 images, 2 described, 2 files ignored"
    catalog = ImageCatalog.model_validate_json(artifacts.data[result.reference])
    assert catalog.images[0].description == "About pictos/securite."

    vision = _Vision()
    work = work.model_copy(update={"config": {"use_vision": False}})
    await PptBuilderCapability().prepare(
        PreparationContext(
            work=work, assets=assets, artifacts=_Artifacts(), vision=cast(Any, vision)
        )
    )
    assert vision.calls == 0


@pytest.mark.asyncio
async def test_a_plan_without_a_library_id_never_reads_the_library():
    bound = _Bound()
    library = tools_mod.capability_image_library(_ctx(bound))
    assert library is not None
    assert await library.lookup({"doc-belgium-flag", "belgium"}) == {}
    assert bound.reads == []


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
            {"title": "Safe", "image": image_id(name.rsplit(".", 1)[0])},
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


_SQUARE_SVG = (
    b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
    b'<rect width="10" height="10" fill="red"/></svg>'
)
_ILLUSTRATOR_SVG = b"""<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
\t<!ENTITY ns_svg "http://www.w3.org/2000/svg">
\t<!ENTITY ns_xlink 'http://www.w3.org/1999/xlink'>
\t<!-- generated -->
]>
<svg xmlns="&ns_svg;" xmlns:xlink="&ns_xlink;" viewBox="0 0 10 10">
<rect width="10" height="10" fill="blue"/></svg>"""


def test_an_illustrator_svg_with_internal_entities_is_kept():
    catalog, _ = prepare_image_library(_zip({"pictos/tablette.svg": _ILLUSTRATOR_SVG}))
    assert [i.path for i in catalog.images] == ["pictos/tablette"]
    assert catalog.rejected == []


@pytest.mark.parametrize(
    "entity",
    [
        b'<!ENTITY xxe SYSTEM "file:///etc/passwd">',
        b'<!ENTITY a "x"><!ENTITY b "&a;&a;">',
        b'<!ENTITY % p "x">',
    ],
)
def test_external_parameter_or_nested_entities_are_refused(entity: bytes):
    svg = _ILLUSTRATOR_SVG.replace(b"\t<!-- generated -->", entity)
    catalog, _ = prepare_image_library(_zip({"x.svg": svg}))
    assert catalog.images == []
    assert "only plain internal entities" in catalog.rejected[0].reason


def test_system_files_are_skipped_without_a_report():
    catalog, _ = prepare_image_library(
        _zip(
            {"PICTOS/Thumbs.db": b"junk", "desktop.ini": b"x", "a.png": png_bytes(4, 4)}
        )
    )
    assert [i.path for i in catalog.images] == ["a"]
    assert catalog.rejected_count == 0


def test_the_svg_of_an_image_wins_and_a_broken_one_falls_back_silently():
    catalog, packs = prepare_image_library(
        _zip(
            {
                "a.png": png_bytes(4, 4),
                "a.svg": _SQUARE_SVG,
                "b.svg": b"<svg broken",
                "b.png": png_bytes(4, 4),
            }
        )
    )
    a, b = catalog.images
    assert (a.path, a.source is not None) == ("a", True)
    assert (b.path, b.source, (b.width, b.height)) == ("b", None, (4, 4))
    assert catalog.rejected_count == 0


@pytest.mark.asyncio
async def test_a_refused_vision_call_is_retried_after_a_pause(monkeypatch):
    monkeypatch.setattr(library_mod, "DESCRIBE_RETRY_DELAYS", (0.0, 0.0))
    catalog, packs = prepare_image_library(LIBRARY)
    calls: list[str] = []

    class _Quota:
        async def describe(self, image: bytes, prompt: str) -> str:
            calls.append(prompt)
            if len(calls) <= 2:
                raise RuntimeError("429 rate limited")
            return '{"description": "ok", "keywords": []}'

    assert await describe_images(catalog, packs, cast(Any, _Quota())) == 2
    assert len(calls) == 4


@pytest.mark.asyncio
async def test_descriptions_stop_at_their_budget_and_the_rest_stays_searchable():
    catalog, packs = prepare_image_library(LIBRARY)
    vision = _Vision()
    assert (
        await describe_images(catalog, packs, cast(Any, vision), budget_seconds=0) == 0
    )
    assert vision.calls == 0
    assert [i.path for i in search(catalog.images, "securite")] == ["pictos/securite"]


def _picture(fmt: str) -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGBA", (6, 3), (0, 0, 255, 128)).save(buffer, format=fmt)
    return buffer.getvalue()


def test_webp_and_gif_are_kept_as_png():
    catalog, packs = prepare_image_library(
        _zip({"a.webp": _picture("WEBP"), "b.gif": _picture("GIF")})
    )
    assert [(i.path, i.member[-4:]) for i in catalog.images] == [
        ("a", ".png"),
        ("b", ".png"),
    ]
    with zipfile.ZipFile(io.BytesIO(packs[PACK_FILE])) as archive:
        assert archive.read(catalog.images[0].member).startswith(b"\x89PNG")


def test_each_rejection_carries_a_code_for_the_ui():
    catalog, _ = prepare_image_library(LIBRARY)
    assert {r.name: r.code for r in catalog.rejected} == {
        "pictos/faux.png": "not_an_image",
        "notes.txt": "unsupported_format",
    }


def test_a_catalogue_prepared_before_the_rejection_codes_still_reads():
    old = b'{"images": [], "rejected": [{"name": "x.svg", "reason": "bad"}], "rejected_count": 1}'
    (rejected,) = ImageCatalog.model_validate_json(old).rejected
    assert (rejected.code, rejected.reason) == (None, "bad")


@pytest.mark.asyncio
async def test_a_partial_match_says_which_words_found_nothing():
    bound = _Bound(descriptions=DESCRIBED)
    answer = await _search_tool(_ctx(bound)).coroutine(query="cadenas belge")
    note, listed = answer.split("\n", 1)
    assert "No image matches 'belge'" in note and "tell the user" in note
    assert json.loads(listed)[0]["name"] == "pictos/securite"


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
            {"title": "Safe", "image": image_id("logo")},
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
