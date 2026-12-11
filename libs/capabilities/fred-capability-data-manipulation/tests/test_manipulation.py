import asyncio
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import pytest
from fred_capability_data_manipulation import execution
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
from fred_sdk.contracts.capability.preparation import PLATFORM_SETTINGS_UPDATED_AT
from fred_sdk.contracts.runtime import PreparationArtifactsPort, RuntimeServices
from langchain_core.messages import ToolMessage
from langchain_core.tools import BaseTool


@pytest.fixture(autouse=True)
def reset_worker_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        execution, "_worker_settings", ("", execution.DEFAULT_CONCURRENT_SCRIPTS)
    )


def _tool(artifacts: PreparationArtifactsPort | None = None) -> BaseTool:
    context = CapabilityContext(
        identity=CapabilityIdentity(user_id="test"),
        config=EmptyModel(),
        turn_options=EmptyModel(),
        services=RuntimeServices(preparation_artifacts=artifacts),
    )
    (tool,) = DataManipulationCapability().tools(context)
    return tool


def _configured_tool(settings: Mapping[str, object], updated_at: str) -> BaseTool:
    artifacts = Mock(spec=PreparationArtifactsPort)
    artifacts.settings.return_value = {
        **settings,
        PLATFORM_SETTINGS_UPDATED_AT: updated_at,
    }
    return _tool(artifacts)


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


async def test_program_limit_counts_utf8_bytes() -> None:
    code = "result = sum(data)  #".ljust(16 * 1024 - 2) + "é"
    assert await manipulate_data(code, "[1,2,3]") == "6"

    with pytest.raises(DataManipulationError, match="Reduce the program to 16 KiB"):
        await manipulate_data(code + "x", "[1,2,3]")


async def test_accepts_a_json_result_of_exactly_eight_kibibytes() -> None:
    output = await manipulate_data("result = 'x' * 8190", "null")
    assert len(output.encode()) == 8192
    assert json.loads(output) == "x" * 8190


@pytest.mark.parametrize(
    ("code", "data", "message"),
    [
        ("result = data", "[", "valid JSON"),
        ("sum(data)", "[1,2,3]", "explicit result ="),
        ("result = next(x for x in data)", "[1,2,3]", "Use a for loop"),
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
async def test_reports_errors_and_stays_usable(
    code: str, data: str, message: str
) -> None:
    with pytest.raises(DataManipulationError, match=message):
        await manipulate_data(code, data)
    assert await manipulate_data("result = sum(data)", "[1,2,3]") == "6"


@pytest.mark.parametrize(
    ("settings", "limit"),
    [
        ({}, 2),
        ({"max_concurrent_scripts": 1}, 1),
        ({"max_concurrent_scripts": 4}, 4),
        ({"max_concurrent_scripts": 9}, 2),
        ({"max_concurrent_scripts": True}, 2),
    ],
)
async def test_concurrent_calls_are_admitted_up_to_the_platform_limit(
    settings: dict[str, object], limit: int
) -> None:
    responses = await asyncio.gather(
        *(
            _call(
                _configured_tool(settings, "2026-01-01T00:00:00.000000+00:00"),
                "result = sum(data)",
                [1, 2, 3],
            )
            for _ in range(12)
        )
    )
    accepted = [item for item in responses if not item.artifact.is_error]
    rejected = [item for item in responses if item.artifact.is_error]
    assert len(accepted) == limit
    assert all(item.content == "6" for item in accepted)
    assert len(rejected) == 12 - limit
    assert all("busy" in item.content for item in rejected)
    assert await manipulate_data("result = 7", "null") == "7"


async def test_older_turn_cannot_restore_previous_worker_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = asyncio.Event()
    release = asyncio.Event()

    async def hold_first_worker(
        _program: bytes, _budget: int
    ) -> tuple[int, bytes, bytes]:
        if not started.is_set():
            started.set()
            await release.wait()
        return 0, b"42\n", b""

    monkeypatch.setattr(execution, "_run_worker", hold_first_worker)
    older = {"max_concurrent_scripts": 4}
    old_update = "2026-01-01T00:00:00.000000+00:00"
    first = asyncio.create_task(
        _call(_configured_tool(older, old_update), "result = 42", None)
    )
    try:
        await asyncio.wait_for(started.wait(), timeout=0.5)
        _configured_tool(
            {"max_concurrent_scripts": 1}, "2026-01-01T00:00:00.000001+00:00"
        )
        stale = _configured_tool(older, old_update)
        rejected = await _call(stale, "result = 42", None)
        assert rejected.artifact.is_error
        assert "busy" in rejected.content
    finally:
        release.set()
        assert (await first).content == "42"
    assert (await _call(stale, "result = 42", None)).content == "42"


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
    execution.update_worker_limit(1, "2026-01-01T00:00:00.000000+00:00")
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
