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
catalogue and bounded packs. Vision describes each picture at preparation, so a
turn searches it by meaning with no model call, and places a picture by its
stable id."""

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
from typing import Dict, List, Literal, Optional, Tuple

import resvg_py
from fred_sdk.contracts.capability.preparation import PreparationVisionPort
from fred_sdk.contracts.runtime import PreparationArtifactsPort
from lxml import etree  # pyright: ignore[reportAttributeAccessIssue]
from PIL import Image
from pydantic import BaseModel, Field, ValidationError, computed_field

from fred_capability_ppt_filler.concurrency import HeavyJobSlot
from fred_capability_ppt_filler.images import NotAnImageError, open_picture

IMAGES_SLOT = "images"
CATALOG_FILE = "catalog.json"
PACK_FILE = "images.zip"

# The total budget and 2 MiB target fit within the worker's artifact count limit.
MAX_PACK_BYTES = 60 * 1024 * 1024
_PACK_TARGET_BYTES = 2 * 1024 * 1024
_PACK_READ_CONCURRENCY = 4
MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_ENTRIES = 2000
MAX_REJECTED_LISTED = 200
MAX_LIBRARY_UPLOAD_BYTES = 64 * 1024 * 1024
_FORMATS = {
    ".png": "PNG",
    ".jpg": "JPEG",
    ".jpeg": "JPEG",
    ".svg": "SVG",
    ".webp": "WEBP",
    ".gif": "GIF",
}
# Not embeddable in a deck as such: stored as PNG (a GIF keeps its first frame).
_CONVERTED = {"WEBP", "GIF"}
_PNG_END = b"\x00\x00\x00\x00IEND\xaeB\x60\x82"
_LIBRARY_TOO_LARGE: Tuple[RejectionCode, str] = (
    "library_too_large",
    "the library exceeds 60 MiB of images",
)
SVG_RASTER_SIDE = 1024
_SVG_DROPPED_TAGS = {"script", "foreignObject"}
_CSS_URL_START = re.compile(r"\burl\s*\(", re.IGNORECASE)
_CSS_URL = re.compile(
    r"""\burl\s*\(\s*(?:'([^']*)'|"([^"]*)"|([^)'"]*))\s*\)""", re.IGNORECASE
)
_IGNORED_PARTS = ("__MACOSX",)
_SYSTEM_FILES = {"thumbs.db", "desktop.ini"}
# One image in several formats: the vector source first, then the lossless one.
_FORMAT_PREFERENCE = {
    ".svg": 0,
    ".png": 1,
    ".jpg": 2,
    ".jpeg": 2,
    ".webp": 3,
    ".gif": 4,
}
_DOCTYPE = re.compile(rb"<!DOCTYPE[^\[>]*(?:\[(.*?)\])?\s*>", re.DOTALL)
_ENTITY = re.compile(
    rb"<!ENTITY\s+([A-Za-z_][\w.-]*)\s+(?:\"([^\"&<%]{0,2048})\"|'([^'&<%]{0,2048})')\s*>"
)
_ENTITY_REF = re.compile(rb"&([A-Za-z_][\w.-]*);")
MAX_SVG_ENTITIES = 64
IMAGE_ID_PREFIX = "img_"
DESCRIBE_CONCURRENCY = 4
DESCRIBE_TIMEOUT_SECONDS = 90.0
# Provider quotas refuse calls for a minute at a time: wait them out, within a
# budget that leaves the preparation (20 min) time to finish.
DESCRIBE_RETRY_DELAYS = (5.0, 15.0, 30.0, 60.0)
DESCRIBE_BUDGET_SECONDS = 900.0
_DESCRIBE_SIDE = 512
# Libraries hold colour variants of one pictogram: room for several pictograms.
MAX_SEARCH_RESULTS = 10
# A result must score at least this share of the best one: a picture matching
# only a side word ("home" for "home office") is left out.
MIN_SCORE_RATIO = 0.5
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
    pack: str = PACK_FILE
    sha256: Optional[str] = None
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


RejectionCode = Literal[
    "unsupported_format",
    "too_many_images",
    "file_too_large",
    "library_too_large",
    "not_an_image",
    "unreadable",
]


class RejectedImage(BaseModel):
    name: str
    # None in catalogues prepared before the codes: the UI shows the detail.
    code: Optional[RejectionCode] = Field(
        default=None, description="Why, for the UI to translate."
    )
    reason: str = Field(description="The detail, in English.")


class ImageLibraryUnavailable(LookupError):
    """A library image whose pack could not be read: a load failure, not a bad id."""


class UnreadableImageLibraryError(ValueError):
    """The ZIP could not be opened."""


LibraryErrorCode = Literal["unreadable_zip", "no_usable_image"]


class ImageCatalog(BaseModel):
    images: List[LibraryImage] = Field(default_factory=list)
    rejected: List[RejectedImage] = Field(default_factory=list)
    rejected_count: int = 0
    error: Optional[str] = Field(default=None, description="The detail, in English.")
    error_code: Optional[LibraryErrorCode] = Field(
        default=None,
        description="Why the whole library failed, for the UI to translate.",
    )


def _readable(name: str) -> Optional[Tuple[str, str]]:
    """(path without extension, extension) of a ZIP entry, None for a skipped one."""
    normalized = name.replace("\\", "/")
    parts = [part.strip() for part in normalized.split("/") if part.strip()]
    if (
        not parts
        or parts[-1].lower() in _SYSTEM_FILES
        or any(
            part in (".", "..") or part.startswith(".") or part in _IGNORED_PARTS
            for part in parts
        )
    ):
        return None
    stem, extension = posixpath.splitext(parts[-1])
    if not stem:
        return None
    return "/".join([*parts[:-1], stem]), extension.lower()


def _key(path: str) -> str:
    return path.strip().strip("/").lower()


def _inline_entities(content: bytes) -> bytes:
    """The SVG with its plain internal entities (Illustrator's namespaces) written
    out and its DOCTYPE dropped. External, parameter or nested entities are refused."""
    if b"<!ENTITY" not in content:
        return content
    doctype = _DOCTYPE.search(content)
    if doctype is None:
        raise NotAnImageError("entity declarations outside a DOCTYPE")
    subset = doctype.group(1) or b""
    declared = list(_ENTITY.finditer(subset))
    leftover = re.sub(rb"<!--.*?-->", b"", _ENTITY.sub(b"", subset), flags=re.DOTALL)
    if leftover.strip() or len(declared) > MAX_SVG_ENTITIES:
        raise NotAnImageError("only plain internal entities are allowed")
    values = {
        m.group(1): m.group(2) if m.group(2) is not None else m.group(3)
        for m in declared
    }
    body = content[: doctype.start()] + content[doctype.end() :]
    if b"<!ENTITY" in body:
        raise NotAnImageError("entity declarations outside the DOCTYPE")
    inlined = _ENTITY_REF.sub(lambda m: values.get(m.group(1), m.group(0)), body)
    if len(inlined) > 2 * len(content) + 65_536:
        raise NotAnImageError("the SVG's entities expand too much")
    return inlined


def _external_css_reference(value: str) -> bool:
    urls = list(_CSS_URL.finditer(value))
    return (
        "@import" in value.lower()
        or len(urls) != len(_CSS_URL_START.findall(value))
        or any(
            not (url[1] or url[2] or url[3] or "").strip().startswith("#")
            for url in urls
        )
    )


def sanitize_svg(content: bytes) -> bytes:
    """The SVG without scripts, event handlers nor any external reference."""
    content = _inline_entities(content)
    parser = etree.XMLParser(
        resolve_entities=False, no_network=True, huge_tree=False, remove_pis=True
    )
    try:
        root = etree.fromstring(content, parser)
    except etree.XMLSyntaxError as exc:
        raise NotAnImageError(f"invalid SVG: {exc}") from exc
    dtd = root.getroottree().docinfo.internalDTD
    if dtd is not None and dtd.entities():
        raise NotAnImageError("entity declarations are not allowed")
    if etree.QName(root).localname != "svg":
        raise NotAnImageError("not an SVG document")
    for element in list(root.iter()):
        if not isinstance(element.tag, str):  # comments
            continue
        name = etree.QName(element).localname
        if name in _SVG_DROPPED_TAGS or (
            name == "style" and _external_css_reference(element.text or "")
        ):
            element.getparent().remove(element)
            continue
        for attribute, value in list(element.attrib.items()):
            local = etree.QName(attribute).localname.lower()
            if (
                local.startswith("on")
                or local == "base"
                or (local == "href" and not value.strip().startswith("#"))
                or _external_css_reference(value)
            ):
                del element.attrib[attribute]
    return etree.tostring(root)


def rasterize_svg(svg: bytes) -> Tuple[bytes, int, int]:
    """PNG of the SVG at SVG_RASTER_SIDE on its largest side."""
    try:
        png = resvg_py.svg_to_bytes(
            svg_string=svg.decode("utf-8"),
            width=SVG_RASTER_SIDE,
            height=SVG_RASTER_SIDE,
        )
        with open_picture(png) as image:
            width, height = image.size
    except (ValueError, UnicodeDecodeError) as exc:
        raise NotAnImageError(f"the SVG cannot be drawn: {exc}") from exc
    if max(width, height) > SVG_RASTER_SIDE or max(width, height) > 20 * min(
        width, height
    ):
        raise NotAnImageError("the SVG is too narrow or too wide to be a picture")
    return bytes(png), width, height


def _decoded(raw: bytes, expected: str) -> Tuple[bytes, int, int, Optional[bytes]]:
    """(embeddable bytes, width, height, sanitised SVG source when there is one)."""
    if expected == "SVG":
        source = sanitize_svg(raw)
        return (*rasterize_svg(source), source)
    with open_picture(raw) as image:
        if image.format != expected:
            raise NotAnImageError(f"not a {expected} file")
        width, height = image.size
        if expected in _CONVERTED:
            buffer = io.BytesIO()
            image.convert("RGBA").save(buffer, format="PNG")
            return buffer.getvalue(), width, height, None
        image.load()
    if expected == "PNG":
        with open_picture(raw) as image:
            image.verify()
        # Pillow's verify stops before checking the final IEND checksum.
        if not raw.endswith(_PNG_END):
            raise NotAnImageError("invalid PNG end chunk")
    return raw, width, height, None


def _pack_name(index: int) -> str:
    return PACK_FILE if index == 0 else f"images-{index:03d}.zip"


def _pack_entries(entries: list[tuple[str, bytes]]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as pack:
        for name, content in entries:
            pack.writestr(name, content)
    return buffer.getvalue()


def prepare_image_library(content: bytes) -> Tuple[ImageCatalog, dict[str, bytes]]:
    """The catalogue and the packs (by name) of one uploaded ZIP. An unusable file is listed
    in ``rejected``, never fatal; an unreadable ZIP raises ``UnreadableImageLibraryError``."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(content))
    except (zipfile.BadZipFile, UnicodeError, NotImplementedError) as exc:
        raise UnreadableImageLibraryError(
            "The image library is not a readable ZIP file"
        ) from exc
    catalog = ImageCatalog()

    def reject(name: str, code: RejectionCode, reason: str) -> None:
        catalog.rejected_count += 1
        if len(catalog.rejected) < MAX_REJECTED_LISTED:
            catalog.rejected.append(
                RejectedImage(name=name[:255], code=code, reason=reason)
            )

    # Group the formats of one image first: its preferred one is tried first.
    groups: Dict[str, List[Tuple[zipfile.ZipInfo, str, str]]] = {}
    for info in archive.infolist():
        readable = None if info.is_dir() else _readable(info.filename)
        if readable is None:
            continue
        path, extension = readable
        if extension not in _FORMATS:
            reject(
                info.filename,
                "unsupported_format",
                "unsupported format (JPEG, PNG, SVG, WebP or GIF only)",
            )
            continue
        key = _key(path)
        if key not in groups and len(groups) >= MAX_ENTRIES:
            reject(
                info.filename,
                "too_many_images",
                f"more than {MAX_ENTRIES} images in the ZIP",
            )
            continue
        groups.setdefault(key, []).append((info, path, extension))

    total_bytes = 0
    shard_bytes = 0
    packs: dict[str, bytes] = {}
    shard: list[tuple[str, bytes]] = []
    with archive:
        for candidates in groups.values():
            candidates.sort(key=lambda candidate: _FORMAT_PREFERENCE[candidate[2]])
            failures: List[Tuple[str, RejectionCode, str]] = []
            for info, path, extension in candidates:
                if info.file_size > MAX_IMAGE_BYTES:
                    failures.append(
                        (info.filename, "file_too_large", "file larger than 20 MiB")
                    )
                    continue
                if total_bytes + info.file_size > MAX_PACK_BYTES:
                    failures.append((info.filename, *_LIBRARY_TOO_LARGE))
                    continue
                try:
                    picture, width, height, source = _decoded(
                        archive.read(info), _FORMATS[extension]
                    )
                except NotAnImageError as exc:
                    failures.append((info.filename, "not_an_image", str(exc)))
                    continue
                except Exception as exc:  # noqa: BLE001 - one bad entry, not the library
                    failures.append((info.filename, "unreadable", type(exc).__name__))
                    continue
                size = len(picture) + (len(source) if source is not None else 0)
                if total_bytes + size > MAX_PACK_BYTES:
                    failures.append((info.filename, *_LIBRARY_TOO_LARGE))
                    continue
                if shard and shard_bytes + size > _PACK_TARGET_BYTES:
                    packs[_pack_name(len(packs))] = _pack_entries(shard)
                    shard = []
                    shard_bytes = 0
                number = f"{len(catalog.images):04d}"
                converted = source is not None or _FORMATS[extension] in _CONVERTED
                member = number + (".png" if converted else extension)
                shard.append((member, picture))
                if source is not None:
                    shard.append((number + ".svg", source))
                shard_bytes += size
                total_bytes += size
                catalog.images.append(
                    LibraryImage(
                        path=path,
                        member=member,
                        pack=_pack_name(len(packs)),
                        sha256=hashlib.sha256(picture).hexdigest(),
                        source=number + ".svg" if source is not None else None,
                        width=width,
                        height=height,
                    )
                )
                failures = []  # another format of it made it: nothing to report
                break
            for name, code, reason in failures:
                reject(name, code, reason)
    if shard:
        packs[_pack_name(len(packs))] = _pack_entries(shard)
    return catalog, packs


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
    catalog: ImageCatalog,
    packs: Mapping[str, bytes],
    vision: PreparationVisionPort,
    budget_seconds: float = DESCRIBE_BUDGET_SECONDS,
) -> int:
    """Fill each image's description and keywords in place; returns how many were
    described. A failed picture keeps none and is still searchable by its name."""
    semaphore = asyncio.Semaphore(DESCRIBE_CONCURRENCY)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + budget_seconds
    out_of_time: List[str] = []

    async def ask(image: LibraryImage) -> Optional[str]:
        picture = await asyncio.to_thread(_for_vision, packs[image.pack], image.member)
        prompt = _DESCRIBE_PROMPT.format(path=image.path)
        # The slot is held while waiting: a refusing quota slows every call down.
        for delay in (*DESCRIBE_RETRY_DELAYS, None):
            if loop.time() >= deadline:
                out_of_time.append(image.path)
                return None
            try:
                return await asyncio.wait_for(
                    vision.describe(picture, prompt), DESCRIBE_TIMEOUT_SECONDS
                )
            except Exception as exc:  # noqa: BLE001 - one picture, not the library
                if delay is None or loop.time() + delay >= deadline:
                    logger.warning(
                        "Vision description of %s failed: %s: %s",
                        image.path,
                        type(exc).__name__,
                        exc,
                    )
                    return None
                await asyncio.sleep(delay)
        return None

    async def describe(image: LibraryImage) -> bool:
        async with semaphore:
            try:
                answer = await ask(image)
            except Exception as exc:  # noqa: BLE001 - its thumbnail, not the library
                logger.warning(
                    "Vision description of %s failed: %s",
                    image.path,
                    type(exc).__name__,
                )
                return False
        if answer is None:
            return False
        described = _parse_described(answer)
        if described is None:
            logger.warning("Vision description of %s is not usable JSON", image.path)
            return False
        image.description = described.description
        image.keywords = described.keywords
        return True

    results = await asyncio.gather(*(describe(i) for i in catalog.images))
    if out_of_time:
        logger.warning(
            "Vision description stopped after %.0f s: %d images left undescribed",
            budget_seconds,
            len(out_of_time),
        )
    return sum(results)


# Words that would match almost every picture.
_STOPWORDS = frozenset(
    "a an and de des du en et for la le les of on the to un une with pour avec sur".split()
)


def _folded(text: str) -> str:
    """Lower case, no accents, separators as spaces: 'Sécurité_Data' -> 'securite data'."""
    plain = unicodedata.normalize("NFKD", text)
    plain = "".join(c for c in plain if not unicodedata.combining(c)).lower()
    return re.sub(r"[\s/_\-.,;:'\"()]+", " ", plain).strip()


def _words(query: str) -> List[str]:
    return [w for w in _folded(query).split() if w not in _STOPWORDS]


def _tokens(text: str) -> frozenset[str]:
    return frozenset(_folded(text).split())


def _hit(word: str, tokens: frozenset[str]) -> bool:
    """A whole word, singular or plural: 'car' matches 'cars', never 'carte'."""
    return (
        word in tokens
        or word + "s" in tokens
        or (len(word) > 3 and word.endswith("s") and word[:-1] in tokens)
    )


def unmatched_words(image: LibraryImage, query: str) -> List[str]:
    """The query's words this image does not match."""
    tokens = _tokens(
        f"{image.path} {' '.join(image.keywords)} {image.description or ''}"
    )
    return [w for w in _words(query) if not _hit(w, tokens)]


def search(
    images: List[LibraryImage], query: str, limit: int = MAX_SEARCH_RESULTS
) -> List[LibraryImage]:
    """The best matches of the query's whole words: the name and the keywords
    weigh more than the description, and a result scores at least
    MIN_SCORE_RATIO of the best one; no match at all gives an empty list."""
    words = _words(query)
    if not words:
        return []
    scored: List[Tuple[int, int, LibraryImage]] = []
    for index, image in enumerate(images):
        name = _tokens(image.path)
        keywords = _tokens(" ".join(image.keywords))
        description = _tokens(image.description or "")
        score = sum(
            3 * _hit(w, name) + 2 * _hit(w, keywords) + _hit(w, description)
            for w in words
        )
        if score:
            scored.append((-score, index, image))
    if not scored:
        return []
    scored.sort()
    floor = -scored[0][0] * MIN_SCORE_RATIO
    return [image for score, _, image in scored[:limit] if -score >= floor]


class ImageLibrary:
    """One turn's view of a prepared library: the catalogue once, a pack only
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

    async def read(
        self, wanted: Mapping[str, LibraryImage], *, slot: HeavyJobSlot | None = None
    ) -> Dict[str, object]:
        """Read only the packs containing a requested image."""
        grouped: dict[str, dict[str, LibraryImage]] = {}
        for value, image in wanted.items():
            grouped.setdefault(image.pack, {})[value] = image
        limit = asyncio.Semaphore(_PACK_READ_CONCURRENCY)

        async def read_pack(
            name: str, images: Mapping[str, LibraryImage]
        ) -> Dict[str, object]:
            async with limit:
                try:
                    pack = await self._artifacts.read_sibling(self._key, name)
                    if pack is None:
                        raise LookupError("the image library is unavailable")
                    run_in_thread = slot.run if slot is not None else asyncio.to_thread
                    return await run_in_thread(_unpack, pack, images)
                except Exception as exc:  # noqa: BLE001 - surfaced per image by the caller
                    error = ImageLibraryUnavailable(str(exc) or type(exc).__name__)
                    error.__cause__ = exc
                    return {value: error for value in images}

        batches = await asyncio.gather(
            *(read_pack(name, images) for name, images in grouped.items())
        )
        return {value: raw for batch in batches for value, raw in batch.items()}


def _unpack(pack: bytes, wanted: Mapping[str, LibraryImage]) -> Dict[str, object]:
    """The CRC checks of tens of MB: off the event loop."""
    with zipfile.ZipFile(io.BytesIO(pack)) as archive:
        members = {image.member for image in wanted.values()}
        unpacked = {member: archive.read(member) for member in members}
        return {value: unpacked[image.member] for value, image in wanted.items()}


def image_library(
    artifacts: Optional[PreparationArtifactsPort], key: str
) -> Optional[ImageLibrary]:
    """The prepared library bound to this turn, None when none is in effect."""
    if artifacts is None or not artifacts.has_result(key):
        return None
    return ImageLibrary(artifacts, key)
