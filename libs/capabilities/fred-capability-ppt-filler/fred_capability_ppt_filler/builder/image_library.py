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

"""The image library of ``ppt_builder``: a ZIP of pictures prepared into a
catalogue and one pack (two artifacts: the worker bounds its writes). Vision
describes each picture at preparation, so a turn searches it by meaning with no
model call, and places a picture by its stable id."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import posixpath
import re
import unicodedata
import zipfile
from collections.abc import Mapping
from typing import Dict, List, Optional, Tuple

import resvg_py
from fred_sdk.contracts.capability.preparation import PreparationVisionPort
from fred_sdk.contracts.runtime import PreparationArtifactsPort
from lxml import etree  # pyright: ignore[reportAttributeAccessIssue]
from PIL import Image
from pydantic import BaseModel, Field, ValidationError, computed_field

from fred_capability_ppt_filler.images import NotAnImageError, open_picture

IMAGES_SLOT = "images"
CATALOG_FILE = "catalog.json"
PACK_FILE = "images.zip"

# The pack is one artifact: the worker refuses a write above 64 MiB.
MAX_PACK_BYTES = 60 * 1024 * 1024
MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_ENTRIES = 2000
MAX_REJECTED_LISTED = 200
MAX_LIBRARY_UPLOAD_BYTES = 64 * 1024 * 1024
_FORMATS = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".svg": "SVG"}
SVG_RASTER_SIDE = 1024
_SVG_DROPPED_TAGS = {"script", "foreignObject"}
_EXTERNAL_URL = re.compile(r"url\(\s*['\"]?\s*(?!#)", re.IGNORECASE)
_IGNORED_PARTS = ("__MACOSX",)
IMAGE_ID_PREFIX = "img_"
DESCRIBE_CONCURRENCY = 4
DESCRIBE_TIMEOUT_SECONDS = 90.0
_DESCRIBE_SIDE = 512
MAX_SEARCH_RESULTS = 5
_DESCRIBE_PROMPT = (
    "Describe this picture so it can be found by a slide-deck image search. Its file "
    "name is '{path}'. Answer with JSON only: {{\"description\": one short English "
    'sentence saying what it shows, "keywords": 5 to 20 lowercase keywords in both '
    "French and English: what it shows, synonyms, related nouns and adjectives (for a "
    "flag: the country, its nationality adjective, 'flag', 'drapeau')}}."
)

logger = logging.getLogger(__name__)


def image_id(path: str) -> str:
    """A stable id from the path: the same image keeps it when the ZIP is replaced."""
    return IMAGE_ID_PREFIX + hashlib.sha256(_key(path).encode()).hexdigest()[:12]


class LibraryImage(BaseModel):
    path: str = Field(
        description="Readable path without extension, e.g. pictos/securite."
    )
    member: str = Field(description="Name of the image in the pack.")
    source: Optional[str] = Field(
        default=None, description="The sanitised SVG in the pack, when rasterised."
    )
    width: int
    height: int
    description: Optional[str] = Field(
        default=None, description="What the picture shows, written by vision."
    )
    keywords: List[str] = Field(
        default_factory=list, description="French and English search keywords."
    )

    @computed_field
    @property
    def id(self) -> str:
        """The value build_presentation takes to place this image."""
        return image_id(self.path)


class RejectedImage(BaseModel):
    name: str
    reason: str


class ImageCatalog(BaseModel):
    images: List[LibraryImage] = Field(default_factory=list)
    rejected: List[RejectedImage] = Field(default_factory=list)
    rejected_count: int = 0


def _readable(name: str) -> Optional[Tuple[str, str]]:
    """(path without extension, extension) of a ZIP entry, None for a skipped one."""
    normalized = name.replace("\\", "/")
    parts = [part.strip() for part in normalized.split("/") if part.strip()]
    if not parts or any(
        part in (".", "..") or part.startswith(".") or part in _IGNORED_PARTS
        for part in parts
    ):
        return None
    stem, extension = posixpath.splitext(parts[-1])
    if not stem:
        return None
    return "/".join([*parts[:-1], stem]), extension.lower()


def _key(path: str) -> str:
    return path.strip().strip("/").lower()


def sanitize_svg(content: bytes) -> bytes:
    """The SVG without scripts, event handlers nor any external reference."""
    if b"<!ENTITY" in content:
        raise NotAnImageError("entity declarations are not allowed")
    parser = etree.XMLParser(
        resolve_entities=False, no_network=True, huge_tree=False, remove_pis=True
    )
    try:
        root = etree.fromstring(content, parser)
    except etree.XMLSyntaxError as exc:
        raise NotAnImageError(f"invalid SVG: {exc}") from exc
    if etree.QName(root).localname != "svg":
        raise NotAnImageError("not an SVG document")
    for element in list(root.iter()):
        if not isinstance(element.tag, str):  # comments
            continue
        name = etree.QName(element).localname
        if name in _SVG_DROPPED_TAGS or (
            name == "style" and _EXTERNAL_URL.search(element.text or "")
        ):
            element.getparent().remove(element)
            continue
        for attribute, value in list(element.attrib.items()):
            local = etree.QName(attribute).localname.lower()
            if (
                local.startswith("on")
                or (local == "href" and not value.startswith("#"))
                or _EXTERNAL_URL.search(value)
                or "@import" in value
            ):
                del element.attrib[attribute]
    return etree.tostring(root)


def _ratio(svg: bytes) -> float:
    """Width over height from the viewBox, else the width and height attributes."""
    root = etree.fromstring(
        svg, etree.XMLParser(resolve_entities=False, no_network=True)
    )
    box = root.get("viewBox", "").replace(",", " ").split()
    try:
        if len(box) == 4:
            return float(box[2]) / float(box[3])
        size = (re.match(r"[\d.]+", root.get(key, "")) for key in ("width", "height"))
        width, height = (float(m.group()) if m else 0.0 for m in size)
        return width / height
    except (ValueError, ZeroDivisionError):
        return 1.0


def rasterize_svg(svg: bytes) -> Tuple[bytes, int, int]:
    """PNG of the SVG at SVG_RASTER_SIDE on its largest side."""
    ratio = _ratio(svg)
    if not 1 / 20 <= ratio <= 20:
        raise NotAnImageError("the SVG is too narrow or too wide to be a picture")
    wide = ratio >= 1
    try:
        png = resvg_py.svg_to_bytes(
            svg_string=svg.decode("utf-8"),
            width=SVG_RASTER_SIDE if wide else None,
            height=None if wide else SVG_RASTER_SIDE,
        )
        with open_picture(png) as image:
            width, height = image.size
    except (ValueError, UnicodeDecodeError) as exc:
        raise NotAnImageError(f"the SVG cannot be drawn: {exc}") from exc
    return bytes(png), width, height


def _decoded(raw: bytes, expected: str) -> Tuple[bytes, int, int, Optional[bytes]]:
    """(embeddable bytes, width, height, sanitised SVG source when there is one)."""
    if expected == "SVG":
        source = sanitize_svg(raw)
        return (*rasterize_svg(source), source)
    with open_picture(raw) as image:
        if image.format != expected:
            raise NotAnImageError(f"not a {expected} file")
        image.verify()
        width, height = image.size
    return raw, width, height, None


def prepare_image_library(content: bytes) -> Tuple[ImageCatalog, bytes]:
    """The catalogue and the pack of one uploaded ZIP. An unusable file is listed
    in ``rejected``, never fatal; an unreadable ZIP raises ``ValueError``."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc:
        raise ValueError("The image library is not a readable ZIP file") from exc
    catalog = ImageCatalog()

    def reject(name: str, reason: str) -> None:
        catalog.rejected_count += 1
        if len(catalog.rejected) < MAX_REJECTED_LISTED:
            catalog.rejected.append(RejectedImage(name=name[:255], reason=reason))

    seen: set[str] = set()
    pack_bytes = 0
    buffer = io.BytesIO()
    with archive, zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as pack:
        entries = [info for info in archive.infolist() if not info.is_dir()]
        for index, info in enumerate(entries):
            readable = _readable(info.filename)
            if readable is None:
                continue
            path, extension = readable
            if index >= MAX_ENTRIES:
                reject(info.filename, f"more than {MAX_ENTRIES} files in the ZIP")
                continue
            expected = _FORMATS.get(extension)
            if expected is None:
                reject(info.filename, "unsupported format (JPEG, PNG or SVG only)")
                continue
            if _key(path) in seen:
                reject(info.filename, "another image has the same path")
                continue
            if info.file_size > MAX_IMAGE_BYTES:
                reject(info.filename, "file larger than 20 MB")
                continue
            if pack_bytes + info.file_size > MAX_PACK_BYTES:
                reject(info.filename, "the library exceeds 60 MB of images")
                continue
            try:
                picture, width, height, source = _decoded(archive.read(info), expected)
            except NotAnImageError as exc:
                reject(info.filename, f"not a usable image: {exc}")
                continue
            except Exception as exc:  # noqa: BLE001 - one bad entry, not the library
                reject(info.filename, f"unreadable: {type(exc).__name__}")
                continue
            number = f"{len(catalog.images):04d}"
            member = number + (".png" if source is not None else extension)
            pack.writestr(member, picture)
            pack_bytes += len(picture)
            if source is not None:
                pack.writestr(number + ".svg", source)
                pack_bytes += len(source)
            seen.add(_key(path))
            catalog.images.append(
                LibraryImage(
                    path=path,
                    member=member,
                    source=number + ".svg" if source is not None else None,
                    width=width,
                    height=height,
                )
            )
    return catalog, buffer.getvalue()


class _Described(BaseModel):
    description: str = Field(min_length=1)
    keywords: List[str] = Field(default_factory=list)


def _for_vision(pack: bytes, member: str) -> bytes:
    """A small JPEG on white: a transparent pictogram stays visible to the model."""
    with zipfile.ZipFile(io.BytesIO(pack)) as archive:
        raw = archive.read(member)
    with open_picture(raw) as image:
        image.thumbnail((_DESCRIBE_SIDE, _DESCRIBE_SIDE))
        flat = Image.new("RGB", image.size, "white")
        rgba = image.convert("RGBA")
        flat.paste(rgba, mask=rgba.getchannel("A"))
    buffer = io.BytesIO()
    flat.save(buffer, format="JPEG", quality=85)
    return buffer.getvalue()


def _parse_described(answer: str) -> Optional[_Described]:
    match = re.search(r"\{.*\}", answer, re.DOTALL)
    if match is None:
        return None
    try:
        described = _Described.model_validate(json.loads(match.group()))
    except (ValueError, ValidationError):
        return None
    words = [w.strip().lower()[:60] for w in described.keywords if w.strip()]
    return _Described(
        description=described.description.strip()[:300],
        keywords=list(dict.fromkeys(words))[:30],
    )


async def describe_images(
    catalog: ImageCatalog, pack: bytes, vision: PreparationVisionPort
) -> int:
    """Fill each image's description and keywords in place; returns how many were
    described. A failed picture keeps none and is still searchable by its name."""
    semaphore = asyncio.Semaphore(DESCRIBE_CONCURRENCY)

    async def describe(image: LibraryImage) -> bool:
        async with semaphore:
            try:
                picture = await asyncio.to_thread(_for_vision, pack, image.member)
                answer = await asyncio.wait_for(
                    vision.describe(picture, _DESCRIBE_PROMPT.format(path=image.path)),
                    DESCRIBE_TIMEOUT_SECONDS,
                )
            except Exception:  # noqa: BLE001 - one picture, not the library
                logger.warning(
                    "Vision description of %s failed", image.path, exc_info=True
                )
                return False
        described = _parse_described(answer)
        if described is None:
            logger.warning("Vision description of %s is not usable JSON", image.path)
            return False
        image.description = described.description
        image.keywords = described.keywords
        return True

    results = await asyncio.gather(*(describe(i) for i in catalog.images))
    return sum(results)


# Short words that match too much as substrings ("de" in "drapeau").
_STOPWORDS = frozenset(
    "a an and de des du en et for la le les of on the to un une with pour avec sur".split()
)


def _folded(text: str) -> str:
    """Lower case, no accents, separators as spaces: 'Sécurité_Data' -> 'securite data'."""
    plain = unicodedata.normalize("NFKD", text)
    plain = "".join(c for c in plain if not unicodedata.combining(c)).lower()
    return re.sub(r"[\s/_\-.,;:'\"()]+", " ", plain).strip()


def search(
    images: List[LibraryImage], query: str, limit: int = MAX_SEARCH_RESULTS
) -> List[LibraryImage]:
    """The best matches of the query's words: the name and the keywords weigh
    more than the description; no match at all gives an empty list."""
    words = [w for w in _folded(query).split() if w not in _STOPWORDS]
    if not words:
        return []
    scored: List[Tuple[int, int, LibraryImage]] = []
    for index, image in enumerate(images):
        name = _folded(image.path)
        keywords = _folded(" ".join(image.keywords))
        description = _folded(image.description or "")
        score = sum(
            3 * (w in name) + 2 * (w in keywords) + (w in description) for w in words
        )
        if score:
            scored.append((-score, index, image))
    return [image for _, _, image in sorted(scored)[:limit]]


class ImageLibrary:
    """One turn's view of a prepared library: the catalogue once, the pack only
    when a deck places one of its images."""

    def __init__(self, artifacts: PreparationArtifactsPort, key: str) -> None:
        self._artifacts = artifacts
        self._key = key
        self._catalog: Optional[ImageCatalog] = None

    async def catalog(self) -> ImageCatalog:
        if self._catalog is None:
            raw = await self._artifacts.read_sibling(self._key, CATALOG_FILE)
            self._catalog = (
                ImageCatalog.model_validate_json(raw) if raw else ImageCatalog()
            )
        return self._catalog

    async def lookup(self, values: set[str]) -> Dict[str, LibraryImage]:
        """The values that are the id of a library image."""
        wanted = {
            v.strip().lower(): v
            for v in values
            if v.strip().lower().startswith(IMAGE_ID_PREFIX)
        }
        if not wanted:
            return {}
        by_id = {image.id: image for image in (await self.catalog()).images}
        return {value: by_id[key] for key, value in wanted.items() if key in by_id}

    async def read(self, wanted: Mapping[str, LibraryImage]) -> Dict[str, object]:
        """Each value's bytes from the pack (one read), or the error that stopped it."""
        if not wanted:
            return {}
        try:
            pack = await self._artifacts.read_sibling(self._key, PACK_FILE)
            if pack is None:
                raise LookupError("the image library is unavailable")
            return await asyncio.to_thread(_unpack, pack, wanted)
        except Exception as exc:  # noqa: BLE001 - surfaced per image by the caller
            return {value: exc for value in wanted}


def _unpack(pack: bytes, wanted: Mapping[str, LibraryImage]) -> Dict[str, object]:
    """The CRC checks of tens of MB: off the event loop."""
    with zipfile.ZipFile(io.BytesIO(pack)) as archive:
        return {value: archive.read(image.member) for value, image in wanted.items()}


def image_library(
    artifacts: Optional[PreparationArtifactsPort], key: str
) -> Optional[ImageLibrary]:
    """The prepared library bound to this turn, None when none is in effect."""
    if artifacts is None or not artifacts.has_result(key):
        return None
    return ImageLibrary(artifacts, key)
