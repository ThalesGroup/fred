import asyncio
import json
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import pytest
from fred_capability_data_manipulation.capability import DataManipulationCapability
from fred_capability_data_manipulation.execution import (
    DataManipulationError,
    manipulate_data,
)
from fred_sdk.contracts.capability import (
    CapabilityContext,
    CapabilityIdentity,
    EmptyModel,
)
from fred_sdk.contracts.runtime import PreparationArtifactsPort, RuntimeServices
from langchain_core.messages import ToolMessage
from langchain_core.tools import BaseTool


def _tool(artifacts: PreparationArtifactsPort | None = None) -> BaseTool:
    context = CapabilityContext(
        identity=CapabilityIdentity(user_id="test"),
        config=EmptyModel(),
        turn_options=EmptyModel(),
        services=RuntimeServices(preparation_artifacts=artifacts),
    )
    (tool,) = DataManipulationCapability().tools(context)
    return tool


async def _call(tool: BaseTool, code: str, data: object) -> ToolMessage:
    message = await tool.ainvoke(
        {
            "type": "tool_call",
            "name": tool.name,
            "id": "test-call",
            "args": {"code": code, "data_json": json.dumps(data)},
        }
    )
    assert isinstance(message, ToolMessage)
    return message


async def test_tool_groups_supplied_rows_and_bounds_calls_per_activation() -> None:
    tool = _tool()
    rows = [{"supplier": "A", "amount": "0.10"}, {"supplier": "A", "amount": "0.20"}]
    code = (
        "from decimal import Decimal\n"
        "totals = {}\n"
        "for row in data:\n"
        "    name = row['supplier']\n"
        "    totals[name] = totals.get(name, Decimal('0')) + Decimal(row['amount'])\n"
        "result = {name: str(amount) for name, amount in totals.items()}"
    )

    for _ in range(3):
        response = await _call(tool, code, rows)
        assert isinstance(response.content, str)
        assert json.loads(response.content) == {"A": "0.30"}
        assert not response.artifact.is_error

    rejected = await _call(tool, code, rows)
    assert rejected.artifact.is_error
    assert "execution reached" in rejected.content
    fresh = await _call(_tool(), "result = data", "a new execution")
    assert fresh.content == '"a new execution"'


async def test_host_file_is_outside_the_worker_inputs(tmp_path: Path) -> None:
    file = tmp_path / "input.txt"
    file.write_text("test data", encoding="utf-8")
    program = (
        "try:\n"
        "    result = open(data).read()\n"
        "except PermissionError:\n"
        "    result = 'blocked'"
    )
    assert await manipulate_data(program, json.dumps(str(file))) == '"blocked"'


async def test_accepts_a_json_result_of_exactly_eight_kibibytes() -> None:
    output = await manipulate_data("result = 'x' * 8190", "null")
    assert len(output.encode()) == 8192
    assert json.loads(output) == "x" * 8190


@pytest.mark.parametrize(
    ("code", "data", "message"),
    [
        ("result = data", "[", "valid JSON"),
        ("result = data", json.dumps("é" * 8192, ensure_ascii=False), "16 KiB"),
        ("result = 'x' * 8192", "null", "Output exceeded"),
        (
            "total = 0\nfor value in range(10000000):\n    total += value\nresult = total",
            "null",
            "execution budget",
        ),
        ("result = len('x' * 24000000)", "null", "memory budget"),
    ],
)
async def test_rejects_excess_and_stays_usable(
    code: str, data: str, message: str
) -> None:
    with pytest.raises(DataManipulationError, match=message):
        await manipulate_data(code, data)
    assert await manipulate_data("result = sum(data)", "[1,2,3]") == "6"


async def test_concurrent_calls_are_admitted_up_to_the_worker_limit() -> None:
    results = await asyncio.gather(
        *(manipulate_data("result = sum(data)", "[1,2,3]") for _ in range(12)),
        return_exceptions=True,
    )
    assert results.count("6") == 2
    rejected = [item for item in results if isinstance(item, DataManipulationError)]
    assert len(rejected) == 10
    assert all("busy" in str(item) for item in rejected)
    assert await manipulate_data("result = 7", "null") == "7"


@pytest.mark.parametrize(
    ("configured", "duration"), [(27, "0.027"), (501, "0.1"), (True, "0.1")]
)
async def test_platform_budget_is_applied_by_the_worker(
    monkeypatch: pytest.MonkeyPatch, configured: object, duration: str
) -> None:
    artifacts = Mock(spec=PreparationArtifactsPort)
    artifacts.settings.return_value = {"execution_budget_ms": configured}
    create_process = asyncio.create_subprocess_exec
    arguments: list[str] = []

    async def capture_worker(*args: str, **kwargs: Any) -> asyncio.subprocess.Process:
        arguments.extend(args)
        return await create_process(*args, **kwargs)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", capture_worker)
    tool = _tool(artifacts)
    assert set(tool.args) == {"code", "data_json"}
    assert (await _call(tool, "result = sum(data)", [1, 2])).content == "3"
    artifacts.settings.assert_called_once_with("data_manipulation:platform:_settings")
    offset = arguments.index("--max-feed-duration")
    assert arguments[offset + 1] == duration


async def test_cancellation_reaps_the_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    create_process = asyncio.create_subprocess_exec
    started: asyncio.Future[asyncio.subprocess.Process] = (
        asyncio.get_running_loop().create_future()
    )

    async def capture_worker(*args: Any, **kwargs: Any) -> asyncio.subprocess.Process:
        process = await create_process(*args, **kwargs)
        started.set_result(process)
        return process

    with monkeypatch.context() as patch:
        patch.setattr(asyncio, "create_subprocess_exec", capture_worker)
        run = asyncio.create_task(manipulate_data("result = 42", "null"))
        worker = await asyncio.wait_for(started, timeout=1.0)
        run.cancel()
        with pytest.raises(asyncio.CancelledError):
            await run
        assert worker.returncode is not None

    assert await manipulate_data("result = 42", "null") == "42"
