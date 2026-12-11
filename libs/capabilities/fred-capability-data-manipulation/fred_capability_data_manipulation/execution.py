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

import asyncio
import json
import sys
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path
from tempfile import TemporaryFile
from threading import Lock
from typing import BinaryIO, Never

MAX_CODE_KIB = 16
MAX_CODE_BYTES = MAX_CODE_KIB * 1024
MAX_DATA_BYTES = 16 * 1024
MAX_RESULT_BYTES = 8 * 1024
DEFAULT_EXECUTION_BUDGET_MS = 100
MIN_EXECUTION_BUDGET_MS = 1
MAX_EXECUTION_BUDGET_MS = 500
DEFAULT_CONCURRENT_SCRIPTS = 2
MIN_CONCURRENT_SCRIPTS = 1
MAX_CONCURRENT_SCRIPTS = 8

_WALL_TIMEOUT_SECONDS = 1.0
_OUTPUT_TOO_LARGE = "Output exceeded 8 KiB. Return a smaller result."
_MONTY_ARGUMENTS = (
    "--max-memory",
    "16777216",
    "--max-recursion-depth",
    "64",
    "--max-suspensions",
    "32",
    "--max-total-sleep",
    "0",
    "/dev/stdin",
)
_worker_lock = Lock()
_active_workers = 0
_worker_settings = ("", DEFAULT_CONCURRENT_SCRIPTS)


class DataManipulationError(Exception):
    """A failure safe to send back to the model."""


def update_worker_limit(limit: int, updated_at: str) -> None:
    """Apply a newer admin setting to the process without interrupting workers."""
    global _worker_settings
    with _worker_lock:
        previous_update, _ = _worker_settings
        if updated_at > previous_update:
            _worker_settings = (updated_at, limit)


@contextmanager
def _worker_slot() -> Iterator[None]:
    """Reserve a slot against the process limit until the worker exits."""
    global _active_workers
    with _worker_lock:
        _, limit = _worker_settings
        if _active_workers >= limit:
            raise DataManipulationError(
                "The data tool is busy. Continue with the data already available."
            )
        _active_workers += 1
    try:
        yield
    finally:
        with _worker_lock:
            _active_workers -= 1


def _reject_json_constant(value: str) -> Never:
    raise ValueError(f"{value} is outside the JSON number grammar")


def _check_json(value: str, message: str) -> None:
    try:
        json.loads(value, parse_constant=_reject_json_constant)
    except (ValueError, RecursionError):
        raise DataManipulationError(message) from None


def _prepare_program(code: str, data_json: str) -> bytes:
    try:
        if len(code) > MAX_CODE_BYTES or len(code.encode()) > MAX_CODE_BYTES:
            raise DataManipulationError(
                f"Reduce the program to {MAX_CODE_KIB} KiB or less. "
                "Pass source values in data_json and read them from data."
            )
        if len(data_json) > MAX_DATA_BYTES or len(data_json.encode()) > MAX_DATA_BYTES:
            raise DataManipulationError("Reduce the input JSON to 16 KiB or less.")
    except UnicodeError:
        raise DataManipulationError(
            "Use valid UTF-8 for the program and input JSON."
        ) from None
    if not code.strip():
        raise DataManipulationError(
            "Provide a short transformation that assigns a value to result."
        )
    _check_json(data_json, "Provide valid JSON in data_json.")

    return (
        "from json import loads as _load_data, dumps as _encode_result\n"
        f"data = _load_data({data_json!r})\n"
        f"{code}\n"
        'print(_encode_result(result, allow_nan=False, separators=(",", ":")))\n'
    ).encode()


def _program_file(program: bytes) -> BinaryIO:
    # Monty reopens stdin as a file, so keep the program in an anonymous file descriptor.
    source = TemporaryFile()
    try:
        source.write(program)
        source.seek(0)
    except BaseException:
        source.close()
        raise
    return source


async def _read_output(stream: asyncio.StreamReader, limit: int) -> bytes:
    try:
        await stream.readexactly(limit + 1)
    except asyncio.IncompleteReadError as error:
        return error.partial
    raise DataManipulationError(_OUTPUT_TOO_LARGE)


async def _run_worker(
    program: bytes, execution_budget_ms: int
) -> tuple[int, bytes, bytes]:
    with await asyncio.to_thread(_program_file, program) as source:
        worker = await asyncio.create_subprocess_exec(
            str(Path(sys.executable).with_name("monty")),
            "--max-feed-duration",
            str(execution_budget_ms / 1000),
            *_MONTY_ARGUMENTS,
            env={},
            stdin=source,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            limit=MAX_RESULT_BYTES,
        )
    assert worker.stdout is not None
    assert worker.stderr is not None
    readers = (
        asyncio.create_task(_read_output(worker.stdout, MAX_RESULT_BYTES + 1)),
        asyncio.create_task(_read_output(worker.stderr, MAX_RESULT_BYTES)),
    )
    try:
        stdout, stderr = await asyncio.gather(*readers)
        return await worker.wait(), stdout, stderr
    except BaseException:
        # Stop the worker before draining the pipes and releasing its slot.
        with suppress(ProcessLookupError):
            worker.kill()
        for reader in readers:
            reader.cancel()
        await asyncio.gather(*readers, return_exceptions=True)
        await worker.communicate()
        raise


async def manipulate_data(
    code: str,
    data_json: str,
    *,
    execution_budget_ms: int = DEFAULT_EXECUTION_BUDGET_MS,
) -> str:
    program = _prepare_program(code, data_json)
    with _worker_slot():
        try:
            async with asyncio.timeout(_WALL_TIMEOUT_SECONDS):
                status, stdout, stderr = await _run_worker(program, execution_budget_ms)
        except TimeoutError:
            raise DataManipulationError(
                "The program reached its deadline. Use fewer rows or simpler operations."
            ) from None
        except OSError:
            raise DataManipulationError(
                "The data tool is temporarily unavailable."
            ) from None

    if status != 0:
        if b"feed time limit exceeded" in stderr:
            raise DataManipulationError(
                "The program exceeded its execution budget. Use fewer rows or simpler operations."
            )
        if b"MemoryError: memory limit exceeded:" in stderr:
            raise DataManipulationError(
                "The program exceeded its memory budget. Use fewer rows or smaller intermediate values."
            )
        if stderr.rstrip().endswith(b"NameError: name 'result' is not defined"):
            raise DataManipulationError(
                "Finish the program with an explicit result = ... assignment of one JSON-compatible value."
            )
        if stderr.rstrip().endswith(b"TypeError: 'list' object is not an iterator"):
            raise DataManipulationError(
                "Use a for loop to process a list or generator expression."
            )
        raise DataManipulationError(
            "The program failed. Check the Python syntax and assign a JSON-compatible value to result."
        )

    payload = stdout.removesuffix(b"\n")
    if len(payload) > MAX_RESULT_BYTES:
        raise DataManipulationError(_OUTPUT_TOO_LARGE)
    try:
        output = payload.decode().strip()
    except UnicodeError:
        raise DataManipulationError(
            "Return a UTF-8 JSON value through result."
        ) from None
    _check_json(
        output, "Assign all output to result so the tool can return one JSON value."
    )
    return output
