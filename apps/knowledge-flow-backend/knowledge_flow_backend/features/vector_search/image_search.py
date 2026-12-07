# app/features/vector_search/service.py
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


import re
from collections.abc import Sequence
from itertools import islice

from fred_core.store.vector_search import STANDALONE_IMAGE_MIME_TYPES, VectorSearchHit

_IMAGE_EXCERPT_CHARS = 1500
_QUOTED_HINT = re.compile(r'"([^"\n]{2,100})"|«([^»\n]{2,100})»|“([^”\n]{2,100})”')


def quoted_image_hints(query: str) -> frozenset[str]:
    """Get the visible labels the caller identified as literal search clues."""
    return frozenset(" ".join(hint.casefold().split()) for match in islice(_QUOTED_HINT.finditer(query), 8) for hint in match.groups() if hint and hint.strip())


def matching_image_hints(text: str, hints: frozenset[str]) -> frozenset[str]:
    """Find complete quoted labels within one passage."""
    normalized = " ".join(text.casefold().split())
    return frozenset(hint for hint in hints if re.search(rf"(?<![\w-]){re.escape(hint)}(?![\w-])", normalized))


def group_image_hits(hits: Sequence[VectorSearchHit], *, limit: int, hints: frozenset[str]) -> tuple[list[VectorSearchHit], dict[str, int]]:
    """Build bounded image candidates with the number of literal labels found."""
    grouped: dict[str, list[VectorSearchHit]] = {}
    seen: set[tuple[str, str]] = set()
    for hit in sorted(hits, key=lambda hit: hit.score or 0.0, reverse=True):
        if hit.mime_type not in STANDALONE_IMAGE_MIME_TYPES or not hit.content or (hit.uid not in grouped and len(grouped) == limit):
            continue
        key = (hit.uid, hit.content)
        if key not in seen:
            seen.add(key)
            grouped.setdefault(hit.uid, []).append(hit)

    candidates: list[VectorSearchHit] = []
    hint_counts: dict[str, int] = {}
    for chunks in grouped.values():
        excerpts = [chunk.content[:_IMAGE_EXCERPT_CHARS] for chunk in chunks]
        evidence = [(excerpt, matching_image_hints(excerpt, hints) if hints else frozenset()) for excerpt in excerpts]
        evidence.sort(key=lambda item: len(item[1]), reverse=True)
        selected = evidence[:1]
        if len(evidence) > 1:
            selected.append(max(evidence[1:], key=lambda item: len(item[1] - selected[0][1])))
        content = "\n\n".join(excerpt for excerpt, _ in selected)
        candidates.append(chunks[0].model_copy(update={"content": content}))
        hint_counts[chunks[0].uid] = len(frozenset().union(*(matched for _, matched in selected)))
    return candidates, hint_counts
