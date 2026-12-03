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

"""Who the agent is talking to, shared by agent model-call paths."""

from fred_sdk.contracts.context import RuntimeContext
from fred_sdk.contracts.prompt_utils import escape_reserved_prompt_tags


def user_identity_instruction(runtime_context: RuntimeContext | None) -> str | None:
    """
    Return the sentence naming the person in the conversation, or None.

    The name and email come from the caller's verified token (stamped by the
    pod), so the agent can greet the person, sign for them or fill a form with
    their email. Nothing is said when the turn has no person behind it.
    """

    if runtime_context is None:
        return None
    name = runtime_context.user_name
    email = runtime_context.user_email
    who = f"{name} ({email})" if name and email else name or email
    if not who:
        return None
    return (
        f"You are talking with {escape_reserved_prompt_tags(who)}, the "
        "signed-in user. Use this identity when the user refers to themselves; "
        "do not mention it unless it is useful."
    )
