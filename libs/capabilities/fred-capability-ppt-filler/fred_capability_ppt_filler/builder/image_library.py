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

"""The company image library of ``ppt_builder``: a ZIP of pictures prepared into a
catalogue and one pack (two artifacts: the worker bounds its writes), then read
at turn time by readable path such as ``pictos/securite``."""

from __future__ import annotations

import asyncio
import io
import posixpath
import re
import zipfile
from collections.abc import Mapping
from typing import Dict, List, Optional, Tuple

import resvg_py
from fred_sdk.contracts.runtime import PreparationArtifactsPort
from lxml import etree  # pyright: ignore[reportAttributeAccessIssue]
from pydantic import BaseModel, Field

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


class LibraryImage(BaseModel):
    path: str = Field(
        description="Readable path without extension, e.g. pictos/securite."
    )
    category: Optional[str] = Field(default=None, description="Folder of the image.")
    member: str = Field(description="Name of the image in the pack.")
    source: Optional[str] = Field(
        default=None, description="The sanitised SVG in the pack, when rasterised."
    )
    width: int
    height: int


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
            parent = posixpath.dirname(path)
            catalog.images.append(
                LibraryImage(
                    path=path,
                    category=parent or None,
                    member=member,
                    source=number + ".svg" if source is not None else None,
                    width=width,
                    height=height,
                )
            )
    return catalog, buffer.getvalue()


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
        """The values naming a library image, with or without its extension."""
        by_key = {_key(image.path): image for image in (await self.catalog()).images}
        found: Dict[str, LibraryImage] = {}
        for value in values:
            key = _key(value)
            image = by_key.get(key)
            if image is None:
                stem, extension = posixpath.splitext(key)
                image = by_key.get(stem) if extension in _FORMATS else None
            if image is not None:
                found[value] = image
        return found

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
