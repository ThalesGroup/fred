# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
# app/core/processors/input/common/vision_image_describer.py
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

# SPDX-License-Identifier: Apache-2.0

import logging
from typing import Any, Dict, List, Optional, Union

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import HumanMessage, SystemMessage

from knowledge_flow_worker.core.processors.input.common.base_image_describer import BaseImageDescriber

logger = logging.getLogger(__name__)

# Sentinel returned by VisionImageDescriber when description fails or comes back
# empty. Callers use it to decide whether to inject the text into their output.
IMAGE_DESCRIPTION_UNAVAILABLE = "Image description not available."

VISION_DESCRIBE_PROMPT_V1 = """
Describe the image.
Start with this sentence: "There is an image showing".
First, summarize the main content.
Then, add precise details—structure, relationships, and any relevant context you can infer.
If the image is a schema or diagram, list components and explain their relationships.
If the image is a chart or graph, name the axes (if visible), units, and summarize key trends and notable values.
If the image is a table, summarize what it contains (headers, key rows/columns, totals) rather than reproducing every cell.
If the image is a screenshot, describe the interface elements that matter (titles, menus, dialogs).
If the image is a photograph, describe scene, objects, and people, including notable attributes.
If the image is a logo or icon, describe its design and any visible text.

Constraints:
- Be concise
- Use at most 4 short paragraphs.
- If you feel you need to describe the image more (if it is complex for exampe), feel free to do so while keeping in mind to be as concise as you can and try to spare no details.
- Output plain text only (no markdown, code fences, or links).
- Do not include image URLs or base64.
- If uncertain, say so briefly instead of inventing details
""".strip()

# Chat attachments: the agent answers follow-up questions from this text alone,
# so it must be exhaustive and literal rather than a retrieval summary.
VISION_ATTACHMENT_PROMPT_V1 = """
Describe the image completely and literally, so that someone who cannot see it can answer any question about it.

1. Text: transcribe every visible piece of text verbatim, in its original language (titles, axis titles, tick labels, legends, annotations, buttons, captions, footers, watermarks). Keep misspellings, cut words and overlapping text exactly as written: never correct, translate or expand them, and never add a vendor or meaning the image does not show.
2. Structure checklist: for each item, say present (with details) or absent: title, axis titles, legend, gridlines (direction, color), borders or frame, logos, fonts (serif or sans-serif, weight, color).
3. Charts:
   - chart type and orientation;
   - each axis: title or "no title", unit, scale, every tick label;
   - first state how many bars, points or slices there are, counting carefully from left to right;
   - then list each one in order. In a histogram, a bar spans the interval between two tick labels: name it by that interval (for example "2.00 to 3.00"), not by a single tick;
   - read each value against the gridlines and the axis scale; mark it approximate when it falls between gridlines;
   - colors of each series.
4. Diagrams:
   - every group or container with its label, and the components inside it; give counts for repeated components (for example "3 redis icons");
   - then every arrow or line, one per line: from, to, direction (one-way or two-way), style (solid or dashed), label. Name the exact element an arrow touches, not just its area;
   - then the components or groups with no connection at all.
5. Tables: reproduce every row and column. Screenshots: layout, every visible text, controls and their state. Photos: scene, objects, people, positions.
6. Main colors and spatial layout of the whole image.

Never invent content: if something is unreadable, say so.
Output plain text only, no markdown, no URLs, no base64.
""".strip()


PPTX_MEDIUM_VISION_DESCRIBE_PROMPT_V1 = """
You are generating a short visual enrichment for a slide that has already been processed by native extraction.

Your goal is not to describe the whole slide like an image caption.
Your goal is to add only visually useful information that is likely missing from the native markdown.

Priorities:
- Recover important visible text embedded in images, screenshots, charts, diagrams, or visual blocks.
- Summarize the useful visual structure only when it adds meaning.
- Describe diagrams, charts, maps, screenshots, or tables only to the extent needed to understand their content.
- Keep only information that improves markdown reading or retrieval.

Do not include:
- decorative details
- colors, background, styling, branding, or general visual impression
- slide numbers
- repetition of content already likely extracted natively
- speculative interpretations when the structure is ambiguous

If the slide contains:
- a diagram: name the main components and their relationships
- a chart: summarize what is being compared and the key visible trend
- a screenshot or web page: extract the important visible text and the purpose of the screen
- a table: summarize the main headers and key takeaway, not every cell
- logos or portraits only: ignore them unless they add essential meaning

Output constraints:
- Output plain text only
- Be concise
- Use at most 4 short paragraphs
- Prefer factual statements
- If uncertain, say so briefly instead of inventing details
""".strip()


VIDEO_SCENE_DESCRIBE_PROMPT_V1 = """
You describe one scene of a video so that it can be found and understood without watching it.
You receive one image holding a few frames of the scene, in chronological order from left to right then top to bottom, and, when people speak, the transcript of that scene.

Describe what is seen and what happens:
- the setting (place, studio, office, outdoors, screen recording...)
- the people: how many, their role or attitude as it appears, what they do; never guess a name unless it is written on screen
- actions and changes between the frames
- text, slides, charts or documents visible on screen: recover their useful content

Do not repeat or paraphrase the transcript: it is stored next to your description.
Use it only to understand the scene.

Output constraints:
- Plain text only, 1 to 3 short paragraphs
- Write in the language of the transcript when there is one, otherwise in English
- Prefer factual statements; if uncertain, say so briefly instead of inventing details
""".strip()


def build_image_describer(system_prompt: str | None = None) -> Optional[BaseImageDescriber]:
    """
    The current stage's describer, or None when the organization chose no vision model.

    The model is the Control Plane's admission for this extraction stage, already built
    and cached by the application context. Never cache the describer itself: a shared
    processor instance may serve the documents of several organizations.
    """
    from knowledge_flow_worker.application_context import get_app_context

    vision = get_app_context().get_vision()
    if vision is None:
        return None
    return VisionImageDescriber(vision[0], system_prompt or VISION_DESCRIBE_PROMPT_V1)


def _stringify_content(content: Union[str, List[Any], Dict[str, Any]]) -> str:
    """
    Fred rationale:
    - Some providers return a list of content parts (e.g., [{'type':'text','text':'...'}]).
    - Normalize to plain text so callers always get a string.
    """
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: List[str] = []
        for p in content:
            if isinstance(p, dict):
                # common LC/OpenAI part shape
                t = p.get("text")
                if isinstance(t, str):
                    parts.append(t)
            elif isinstance(p, str):
                parts.append(p)
        return " ".join(parts)
    if isinstance(content, dict):
        # last resort: try typical key
        t = content.get("text")
        return t if isinstance(t, str) else ""
    return ""


def _normalize_image_data_url(image_base64: str) -> str:
    """
    Why:
        Vision providers do not agree on whether callers should send raw base64
        bytes or a full `data:image/...;base64,...` URL, and Fred now receives
        both forms depending on the ingestion path.

    How to use:
        Pass either a raw base64 payload or an existing data URI. The helper
        returns a valid `image_url.url` string ready for multimodal model calls.

    Example:
        `url = _normalize_image_data_url("data:image/jpeg;base64,/9j/4AAQ...")`
    """
    normalized = image_base64.strip()
    if normalized.startswith("data:image/"):
        return normalized
    return f"data:image/png;base64,{normalized}"


class VisionImageDescriber(BaseImageDescriber):
    """
    Fred rationale:
    - Provider-agnostic: any LangChain chat model that supports images (OpenAI 4o/mini, Azure 4o, Ollama vision).
    - Prompt lives here; transport/auth stays in fred_core.model_hub.
    """

    def __init__(self, model: BaseChatModel, system_prompt: str, max_tokens: int = 512):
        # Bind per-call kwargs like max_tokens via LC's .bind()
        self.model = model
        self.system_prompt = system_prompt
        self.max_tokens = max_tokens

    def describe(self, image_base64: str) -> str:
        """
        Why:
            Convert one image payload into a short plain-text description that
            can be injected safely into Markdown output.

        How to use:
            Pass either raw image base64 or an existing `data:image/...` URI.
            The method normalizes the payload for multimodal chat providers and
            returns a provider-safe plain-text description.

        Example:
            `description = describer.describe("data:image/jpeg;base64,/9j/4AAQ...")`
        """
        return self.describe_images([image_base64], "Please describe this image.")

    def describe_images(self, images_base64: list[str], instruction: str) -> str:
        """Describe several images in one request, such as the frames of one video scene."""
        try:
            parts: list[str | dict[str, Any]] = [{"type": "text", "text": instruction}]
            parts += [{"type": "image_url", "image_url": {"url": _normalize_image_data_url(image)}} for image in images_base64]
            messages = [SystemMessage(content=self.system_prompt), HumanMessage(content=parts)]
            # NOTE: model kwargs already bound; no 'config' needed here.
            result = self.model.invoke(messages)
            text = _stringify_content(getattr(result, "content", "")).strip()
            return text or IMAGE_DESCRIPTION_UNAVAILABLE
        except Exception as e:
            # Provider errors can be long or echo the request: type and a clipped message only.
            logger.warning("Vision description failed: %s: %s", type(e).__name__, str(e)[:200])
            return IMAGE_DESCRIPTION_UNAVAILABLE
