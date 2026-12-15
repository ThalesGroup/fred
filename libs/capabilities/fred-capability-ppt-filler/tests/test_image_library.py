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
    PreparationContext,
    PreparationWork,
)
from fred_sdk.contracts.runtime import RuntimeServices
from port_fakes import FakeWorkspace
from pptx import Presentation
from pptx.shapes.picture import Picture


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
    catalog, pack = prepare_image_library(LIBRARY)
    assert [i.path for i in catalog.images] == ["pictos/securite", "logo"]
    assert catalog.images[0].id == image_id("Pictos/Securite") != catalog.images[1].id
    assert catalog.images[0].id.startswith("img_")
    assert (catalog.images[0].width, catalog.images[0].height) == (20, 10)
    rejected = {r.name: r.reason for r in catalog.rejected}
    assert set(rejected) == {"pictos/securite.jpeg", "pictos/faux.png", "notes.txt"}
    assert "same path" in rejected["pictos/securite.jpeg"]
    assert catalog.rejected_count == 3
    with zipfile.ZipFile(io.BytesIO(pack)) as archive:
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
async def test_a_library_without_any_usable_image_fails_its_preparation():
    work, assets = _work(_zip({"notes.txt": b"hello"}))
    with pytest.raises(ValueError, match="no usable JPEG, PNG or SVG"):
        await PptBuilderCapability().prepare(
            PreparationContext(work=work, assets=assets, artifacts=_Artifacts())
        )


class _Bound:
    """The turn's ``PreparationArtifactsPort`` with the platform library published."""

    def __init__(
        self,
        key: str = PLATFORM_IMAGES_KEY,
        library: bytes = LIBRARY,
        descriptions: Optional[dict[str, tuple[str, list[str]]]] = None,
    ) -> None:
        self.key = key
        catalog, pack = prepare_image_library(library)
        for image in catalog.images:
            if image.path in (descriptions or {}):
                image.description, image.keywords = (descriptions or {})[image.path]
        self.files = {CATALOG_FILE: catalog.model_dump_json().encode(), PACK_FILE: pack}
        self.reads: list[str] = []

    def has_result(self, capability_id: str) -> bool:
        return capability_id == self.key

    def settings(self, capability_id: str) -> dict:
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


def test_search_ranks_the_name_first_and_ignores_short_words():
    images = [
        LibraryImage(path="other", member="1", width=1, height=1, description="a flag"),
        LibraryImage(path="flags/belgium", member="2", width=1, height=1),
        LibraryImage(
            path="x", member="3", width=1, height=1, keywords=["drapeau", "belge"]
        ),
    ]
    assert [i.path for i in search(images, "flag of belgium")] == [
        "flags/belgium",
        "other",
    ]
    assert [i.path for i in search(images, "le drapeau belge")] == ["x"]
    assert search(images, "de la") == []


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
        if shape.shape_type == 13  # MSO_SHAPE_TYPE.PICTURE
    ]
    assert pictures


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
    catalog, pack = prepare_image_library(_zip(entries))
    (image,) = catalog.images
    assert (image.path, image.width, image.height) == ("pictos/alerte", 512, 1024)
    assert [r.name for r in catalog.rejected] == ["long.svg"]
    with zipfile.ZipFile(io.BytesIO(pack)) as archive:
        assert archive.read(image.member).startswith(b"\x89PNG")
        source = archive.read(cast(str, image.source))
    assert b"script" not in source and b"onload" not in source and b"evil" not in source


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
    assert vision.calls == 2


@pytest.mark.asyncio
async def test_prepare_stores_the_descriptions_unless_vision_is_turned_off():
    work, assets = _work(LIBRARY)
    artifacts = _Artifacts()
    result = await PptBuilderCapability().prepare(
        PreparationContext(
            work=work, assets=assets, artifacts=artifacts, vision=cast(Any, _Vision())
        )
    )
    assert result.summary == "Prepared 2 images, 2 described, 3 files ignored"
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
    assert await library.lookup({"12c246c0b2a8471cb94b7e6de449cb45", "belgium"}) == {}
    assert bound.reads == []


def _rgba_square() -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGBA", (40, 40), (0, 0, 0, 0)).save(buffer, format="PNG")
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("picture", "whole"), [(_rgba_square(), True), (_jpeg(), False)]
)
@pytest.mark.asyncio
async def test_a_pictogram_is_fitted_whole_and_a_photo_fills_its_frame(
    monkeypatch, picture: bytes, whole: bool
):
    async def _no_pdf(_bytes: bytes, *, suffix: str, **_options):
        return None

    monkeypatch.setattr(tools_mod, "convert_office_bytes_to_pdf", _no_pdf)
    template = build_showcase_template()
    inventory = analyze_template(template).inventory
    assert inventory is not None
    workspace = FakeWorkspace()
    bound = _Bound(library=_zip({"picto.png" if whole else "photo.jpg": picture}))

    async def load() -> bytes:
        return template

    tools = {
        t.name: cast(Any, t)
        for t in build_builder_tools(_ctx(bound, workspace=workspace), load, inventory)
    }
    name = "picto" if whole else "photo"
    text, result = await tools[BUILD_TOOL_NAME].coroutine(
        slides=[
            {"title": "Kick-off", "subtitle": "Team"},
            {"title": "Safe", "image": image_id(name)},
        ]
    )
    assert not result.is_error, text
    deck = Presentation(io.BytesIO(workspace.writes[-1]["content"]))
    (found,) = [s for sl in deck.slides for s in sl.shapes if s.shape_type == 13]
    shape = cast(Picture, found)
    cropped = any(
        (shape.crop_left, shape.crop_right, shape.crop_top, shape.crop_bottom)
    )
    assert cropped is not whole
    if whole:
        assert abs(shape.width - shape.height) <= 1
