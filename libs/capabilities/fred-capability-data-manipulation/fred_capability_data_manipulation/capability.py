# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

from __future__ import annotations

from fred_sdk.contracts.capability import (
    AgentCapability,
    CapabilityContext,
    CapabilityManifest,
    EmptyModel,
    TeamScopePolicy,
)
from fred_sdk.contracts.capability.preparation import (
    PLATFORM_SETTINGS_SLOT,
    PLATFORM_SETTINGS_UPDATED_AT,
)
from fred_sdk.contracts.context import (
    ToolContentBlock,
    ToolContentKind,
    ToolInvocationResult,
)
from fred_sdk.contracts.models import FieldSpec
from langchain_core.tools import BaseTool, tool
from pydantic import BaseModel, Field

from .execution import (
    DEFAULT_CONCURRENT_SCRIPTS,
    DEFAULT_EXECUTION_BUDGET_MS,
    MAX_CODE_KIB,
    MAX_CONCURRENT_SCRIPTS,
    MAX_EXECUTION_BUDGET_MS,
    MIN_CONCURRENT_SCRIPTS,
    MIN_EXECUTION_BUDGET_MS,
    DataManipulationError,
    manipulate_data,
    update_worker_limit,
)

CAPABILITY_ID = "data_manipulation"
TOOL_NAME = "manipulate_data"
_MAX_RUNS_PER_ACTIVATION = 3


class ManipulateDataArgs(BaseModel):
    data_json: str = Field(
        description="A JSON string of at most 16 KiB containing the source records and other values already available to you. The tool exposes these values in data. Use {} when the program needs no input.",
    )
    code: str = Field(
        description=f"Python code of at most {MAX_CODE_KIB} KiB. Read inputs from data, use explicit loops for iteration, and finish with an explicit result = ... assignment of one JSON-compatible value.",
    )


def _response(text: str, *, is_error: bool = False) -> tuple[str, ToolInvocationResult]:
    return text, ToolInvocationResult(
        tool_ref=TOOL_NAME,
        blocks=(ToolContentBlock(kind=ToolContentKind.TEXT, text=text),),
        is_error=is_error,
    )


class DataManipulationCapability(AgentCapability[EmptyModel, EmptyModel, EmptyModel]):
    ConfigModel = EmptyModel
    manifest = CapabilityManifest(
        id=CAPABILITY_ID,
        version="0.1.0",
        name="capability.data_manipulation.name",
        description="capability.data_manipulation.description",
        icon="analytics",
        team_scope=TeamScopePolicy.ADMIN_GATED,
        supports_default_activation=True,
        platform_settings_fields=[
            FieldSpec(
                key="execution_budget_ms",
                type="integer",
                default=DEFAULT_EXECUTION_BUDGET_MS,
                min=MIN_EXECUTION_BUDGET_MS,
                max=MAX_EXECUTION_BUDGET_MS,
                title="capability.data_manipulation.execution_budget.title",
                description="capability.data_manipulation.execution_budget.description",
            ),
            FieldSpec(
                key="max_concurrent_scripts",
                type="integer",
                default=DEFAULT_CONCURRENT_SCRIPTS,
                min=MIN_CONCURRENT_SCRIPTS,
                max=MAX_CONCURRENT_SCRIPTS,
                title="capability.data_manipulation.concurrent_scripts.title",
                description="capability.data_manipulation.concurrent_scripts.description",
            ),
        ],
    )

    def tools(self, ctx: CapabilityContext[EmptyModel, EmptyModel]) -> list[BaseTool]:
        remaining_runs = _MAX_RUNS_PER_ACTIVATION
        artifacts = ctx.services.preparation_artifacts
        settings = (
            artifacts.settings(f"{CAPABILITY_ID}:platform:{PLATFORM_SETTINGS_SLOT}")
            if artifacts
            else {}
        )
        budget = settings.get("execution_budget_ms")
        execution_budget_ms = (
            budget
            if type(budget) is int
            and MIN_EXECUTION_BUDGET_MS <= budget <= MAX_EXECUTION_BUDGET_MS
            else DEFAULT_EXECUTION_BUDGET_MS
        )
        slots = settings.get("max_concurrent_scripts")
        max_concurrent_scripts = (
            slots
            if type(slots) is int
            and MIN_CONCURRENT_SCRIPTS <= slots <= MAX_CONCURRENT_SCRIPTS
            else DEFAULT_CONCURRENT_SCRIPTS
        )
        updated_at = settings.get(PLATFORM_SETTINGS_UPDATED_AT)
        if isinstance(updated_at, str):
            update_worker_limit(max_concurrent_scripts, updated_at)

        @tool(
            TOOL_NAME,
            args_schema=ManipulateDataArgs,
            description=(
                "Use this tool for calculations and data transformations. Apply "
                "reproducible rules to compute totals, join or group records, filter "
                "rows, convert units, or check values. "
                "When the inputs come from documents or attachments, retrieve "
                "the values with the appropriate tools first. Put source records "
                "and parameters in data_json and read them from data to keep the "
                f"script within {MAX_CODE_KIB} KiB. Finish with an explicit result = ... assignment. "
                "Base your answer on the returned value. For exact decimal arithmetic, "
                "use Decimal with strings and return decimal values as strings."
            ),
            response_format="content_and_artifact",
        )
        async def manipulate(
            code: str, data_json: str
        ) -> tuple[str, ToolInvocationResult]:
            nonlocal remaining_runs
            if remaining_runs == 0:
                return _response(
                    "This execution reached its data processing limit. Use the results already available.",
                    is_error=True,
                )
            remaining_runs -= 1
            try:
                return _response(
                    await manipulate_data(
                        code,
                        data_json,
                        execution_budget_ms=execution_budget_ms,
                    )
                )
            except DataManipulationError as error:
                return _response(str(error), is_error=True)

        return [manipulate]
