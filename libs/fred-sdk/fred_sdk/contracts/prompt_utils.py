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

"""
Canonical prompt-template token registry.

Why this module exists:
- define the single source of truth for which {tokens} are substituted in
  user-authored system prompts
- let the renderer in fred-runtime import that token set, so the registry and
  the substitution stay in sync automatically

Why there is no validator here (#2277):
- the renderer substitutes a token only when it is present in this registry and
  otherwise leaves the matched text verbatim, so an unrecognized `{token}` is
  already harmless — it renders as itself and cannot crash the agent
- rejecting unknown tokens at save time was therefore a false positive: it
  blocked prompts such as `Hello {name}` that would have rendered correctly,
  with no in-product documentation or UI hint to warn the author
- the accepted trade-off is that a typo (`{todya}`) now reaches the prompt as
  literal text instead of being caught on write; that failure is visible to the
  author in the agent's output

How to use:
- import PROMPT_SAFE_TOKENS to get the canonical {token} → description map
- call find_reserved_prompt_tag(text) before storing an authored prompt
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Final, Literal

if TYPE_CHECKING:
    from langchain.agents.middleware.types import ModelRequest
    from langchain_core.messages import HumanMessage

# Canonical set of runtime tokens available in user-authored system prompts.
# Key   = token name (used inside {…} in the prompt text).
# Value = human-readable description, intended for a prompt-editor UI hint.
#
# To add a new supported token: add one entry here plus its runtime value in
# `safe_prompt_token_map` (fred-runtime) — no other site needs to change.
PROMPT_SAFE_TOKENS: Final[dict[str, str]] = {
    "response_language": "Human-readable response language (e.g. English, français)",
    "session_id": "Active session identifier",
    "user_id": "Authenticated user identifier",
    "agent_id": "Agent definition identifier",
}

# The XML tags fred-runtime wraps around the five system-prompt blocks, in
# prompt order. No prefix: this tuple alone defines what an authored prompt
# may not contain, so adding a block means adding its name here.
RESERVED_PROMPT_TAGS: Final[tuple[str, ...]] = (
    "platform_instructions",
    "platform_prompt",
    "tools",
    "business_context",
    "agent_instructions",
)

# Opening, closing or self-closing form of a reserved tag, attributes allowed
# (`<tools x="1">` reads as the same block to a model). Whitespace inside the
# brackets is tolerated so `< /tools >` cannot slip past the check.
_RESERVED_TAG_RE: Final = re.compile(
    r"<\s*/?\s*(" + "|".join(RESERVED_PROMPT_TAGS) + r")(?=[\s/>])[^>]*>",
    re.IGNORECASE,
)


def find_reserved_prompt_tag(text: str) -> str | None:
    """
    Return the name of the first reserved tag written as an XML tag in `text`,
    or None when the text contains none.

    Used by control-plane to refuse an authored prompt at save time. Every
    other XML/HTML tag is legitimate prompt structure and is not reported.
    """

    match = _RESERVED_TAG_RE.search(text)
    return match.group(1).lower() if match else None


def escape_reserved_prompt_tags(text: str) -> str:
    """
    Neutralise reserved tags in data-derived text (`<` becomes `&lt;`), so a
    file name or an id can never open or close a system-prompt block.

    For data only: an authored prompt is refused with find_reserved_prompt_tag
    instead of being rewritten.
    """

    return _RESERVED_TAG_RE.sub(lambda match: "&lt;" + match.group(0)[1:], text)


# `lc_source` of a user-role message that carries context data the platform adds
# (an edited document, a calling agent's turns), so code looking for the user's
# latest request or a turn boundary can skip it.
CONTEXT_DATA_SOURCE: Final = "fred_context_data"


def is_context_data(message: object) -> bool:
    """True for a message built by `context_data_message`: data, not a request."""

    kwargs = getattr(message, "additional_kwargs", None)
    return isinstance(kwargs, dict) and kwargs.get("lc_source") == CONTEXT_DATA_SOURCE


def context_data_message(label: str, text: str) -> HumanMessage:
    """
    Wrap platform-supplied data as a labelled, escaped user-role message
    marked with CONTEXT_DATA_SOURCE.
    """

    from langchain_core.messages import HumanMessage  # `agents` extra only

    return HumanMessage(
        content=escape_reserved_prompt_tags(f"[{label}]\n{text}"),
        additional_kwargs={"lc_source": CONTEXT_DATA_SOURCE},
    )


def add_prompt_fragment(
    request: ModelRequest,
    *,
    block: Literal["tools", "agent_instructions"],
    title: str,
    text: str,
) -> ModelRequest:
    """
    Add a capability's named fragment at the end of a system-prompt block,
    for one model call.

    The fragment is escaped, and authored blocks refuse reserved tags at
    save, so the first closing tag found is assumed to be the block's own;
    `tools` may still carry unescaped MCP connection instructions. Without
    `<agent_instructions>` (an agent with no text) that block is created after
    `</tools>`; with neither block the fragment goes at the end. An empty text
    leaves the request unchanged.
    """

    from langchain_core.messages import SystemMessage  # `agents` extra only

    if not text.strip():
        return request
    fragment = escape_reserved_prompt_tags(f"## {title}\n\n{text.strip()}")
    prompt = request.system_prompt or ""
    if (close := prompt.find(f"\n</{block}>")) >= 0:
        prompt = f"{prompt[:close]}\n\n{fragment}{prompt[close:]}"
    elif block == "agent_instructions" and (end := prompt.find("\n</tools>")) >= 0:
        end += len("\n</tools>")
        created = f"<agent_instructions>\n{fragment}\n</agent_instructions>"
        prompt = f"{prompt[:end]}\n\n{created}{prompt[end:]}"
    else:
        prompt = f"{prompt}\n\n{fragment}" if prompt else fragment
    return request.override(system_message=SystemMessage(content=prompt))


def strip_reserved_prompt_tags(text: str) -> str:
    """
    Remove reserved tag markup from model-written prompt text, keeping the
    words between tags. For generated drafts only; authored prompts are refused.
    """

    return _RESERVED_TAG_RE.sub("", text)
