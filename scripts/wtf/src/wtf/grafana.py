"""Publish local task output and live status to the deployment factory's Alloy."""

from __future__ import annotations

import asyncio
import http.client
import json
import os
import re
import socket
import sys
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from enum import IntEnum
from hashlib import sha256
from pathlib import Path
from queue import Empty, Full, Queue
from threading import Event, Thread
from urllib.parse import urlencode

import click

LOG_LIMIT = 16384
BATCH_SIZE = 128
HEARTBEAT_SECONDS = 5
INVENTORY_SECONDS = 900
ANSI_ESCAPE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
SERVICE_NAMES = {
    "control-plane-backend": "control-plane",
    "fred-agents": "fred-agents",
    "knowledge-flow-backend": "knowledge-flow",
    "frontend": "frontend",
}
READINESS_PATHS = {
    "control-plane": "/control-plane/v1/ready",
    "knowledge-flow": "/knowledge-flow/v1/ready",
    "frontend": "/",
}


class State(IntEnum):
    STARTING = 1
    RUNNING = 2
    READY = 3
    UNHEALTHY = 4
    FAILED = 5
    STOPPED = 6


@dataclass(frozen=True)
class Service:
    name: str
    port: int | None
    path: str | None
    tracks_status: bool = True

    def reachable(self) -> bool:
        assert self.port is not None
        try:
            if self.path is None:
                with socket.create_connection(("127.0.0.1", self.port), timeout=1):
                    return True
            return local_status(self.port, self.path, timeout=7) == 200
        except (OSError, http.client.HTTPException):
            return False


def describe_service(
    label: str,
    root: Path,
    cwd: Path,
    argv: tuple[str, ...],
    *,
    tracks_status: bool = True,
) -> Service:
    if not tracks_status:
        return Service(label, None, None, tracks_status=False)
    relative = cwd.relative_to(root).parts if cwd.is_relative_to(root) else ()
    name = None
    if len(relative) == 2 and relative[0] == "apps":
        name = SERVICE_NAMES.get(relative[1])
    if name is None:
        return Service(label, None, None)
    if any(re.search(r"\brun-worker\b", arg) for arg in argv):
        return Service(f"{name}-worker", None, None)

    command = " ".join(argv)
    # This is the listener the checked-out task asks vscode-run-service.sh to own.
    port = re.search(r"vscode-run-service\.sh\s+:(\d{1,5})(?=\s|$)", command)
    if port:
        return Service(name, int(port[1]), READINESS_PATHS.get(name))
    return Service(label, None, None)


def local_status(
    port: int, path: str, payload: bytes | None = None, *, timeout: float = 1
) -> int:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        if payload is None:
            connection.request("GET", path)
        else:
            connection.request(
                "POST", path, payload, {"Content-Type": "application/json"}
            )
        return connection.getresponse().status
    finally:
        connection.close()


@dataclass(frozen=True)
class Record:
    source: str
    service: str
    timestamp: str
    line: str


class Grafana:
    def __init__(
        self, root: Path, port: int, grafana_port: int, services: dict[str, Service]
    ) -> None:
        self.port = port
        suffix = sha256(str(root).encode()).hexdigest()[:10]
        name = re.sub(r"[^A-Za-z0-9_-]+", "-", f"{root.parent.name}-{root.name}")
        self.worktree = f"{name.strip('-')[:80]}-{suffix}"
        query = urlencode({"var-worktree": self.worktree, "refresh": "5s"})
        self.url = (
            f"http://127.0.0.1:{grafana_port}/d/fred-local-logs/fred-logs?{query}"
        )
        self.services = services
        self.states: dict[str, State] = {}
        self.logs: deque[Record] = deque(maxlen=BATCH_SIZE * 4)
        self.terminal: Queue[bytes] = Queue(maxsize=BATCH_SIZE)
        self.terminal_done = Event()
        self.mirror = Thread(target=self.write_terminal, daemon=True)
        self.mirror.start()
        self.changed = False
        self.closing = asyncio.Event()
        self.offline = False
        self.announced = False

    def state(self, task: str, state: State) -> None:
        if self.services[task].tracks_status and self.states.get(task) != state:
            self.states[task] = state
            self.changed = True

    def close(self) -> None:
        self.terminal_done.set()
        self.closing.set()

    def write_terminal(self) -> None:
        try:
            while True:
                try:
                    chunk = memoryview(self.terminal.get(timeout=0.1))
                except Empty:
                    if self.terminal_done.is_set():
                        return
                    continue
                while chunk:
                    chunk = chunk[os.write(sys.stdout.fileno(), chunk) :]
        except (OSError, ValueError):
            return

    def append(self, service: str, data: bytes) -> None:
        line = ANSI_ESCAPE.sub("", data.decode("utf-8", errors="replace")).strip("\r\n")
        if line:
            self.logs.append(Record("wtf", service, str(time.time_ns()), line))

    async def capture(self, task: str, output: asyncio.StreamReader) -> None:
        service = self.services[task].name
        pending = bytearray()
        while chunk := await output.read(8192):
            try:
                self.terminal.put_nowait(chunk)
            except Full:
                # Drop the terminal copy if its reader stalls. Keep collecting logs below.
                pass
            pending.extend(chunk)
            while pending:
                newline = pending.find(b"\n", 0, LOG_LIMIT)
                size = newline + 1 if newline >= 0 else LOG_LIMIT
                if len(pending) < size:
                    break
                self.append(service, pending[:size])
                del pending[:size]
        if pending:
            self.append(service, pending)

    async def monitor(self, task: str, process: asyncio.subprocess.Process) -> None:
        service = self.services[task]
        if not service.tracks_status:
            return
        if service.port is None:
            if process.returncode is None:
                self.state(task, State.RUNNING)
            return
        started = asyncio.get_running_loop().time()
        while process.returncode is None:
            ready = await asyncio.to_thread(service.reachable)
            if process.returncode is not None:
                return
            if ready:
                self.state(task, State.READY)
            elif self.states[task] != State.STARTING or (
                asyncio.get_running_loop().time() - started >= 30
            ):
                self.state(task, State.UNHEALTHY)
            await asyncio.sleep(2)

    def push(self, records: list[Record]) -> bool:
        grouped = defaultdict(list)
        for record in records:
            grouped[record.source, record.service].append(
                [record.timestamp, record.line]
            )
        streams = [
            {
                "stream": {
                    "source": source,
                    "worktree": self.worktree,
                    "service": service,
                },
                "values": values,
            }
            for (source, service), values in grouped.items()
        ]
        payload = json.dumps({"streams": streams}).encode()
        try:
            return 200 <= local_status(self.port, "/loki/api/v1/push", payload) < 300
        except (OSError, http.client.HTTPException):
            return False

    async def publish(self) -> None:
        loop = asyncio.get_running_loop()
        heartbeat_at = inventory_at = retry_at = 0.0
        while True:
            closing = self.closing.is_set()
            now = loop.time()
            if now >= retry_at or closing:
                records = []
                if now >= inventory_at:
                    records.extend(
                        Record("wtf-inventory", service.name, str(time.time_ns()), "{}")
                        for service in self.services.values()
                        if service.tracks_status
                    )
                    inventory_at = now + INVENTORY_SECONDS
                if self.changed or now >= heartbeat_at or closing:
                    records.extend(
                        Record(
                            "wtf-status",
                            self.services[task].name,
                            str(time.time_ns()),
                            json.dumps({"state": state.value}),
                        )
                        for task, state in self.states.items()
                    )
                    self.changed = False
                    heartbeat_at = now + HEARTBEAT_SECONDS
                if closing:
                    # Send the most recent output with the final status.
                    while len(self.logs) > BATCH_SIZE:
                        self.logs.popleft()
                limit = min(BATCH_SIZE, len(self.logs))
                records.extend(self.logs.popleft() for _ in range(limit))
                if records:
                    ok = await asyncio.to_thread(self.push, records)
                    if not ok:
                        if not self.offline:
                            click.echo(
                                f"Grafana log collector is unavailable on 127.0.0.1:{self.port}. "
                                "Fred output is still available in this terminal.",
                                err=True,
                            )
                        self.offline = True
                        inventory_at = retry_at = loop.time() + HEARTBEAT_SECONDS
                    else:
                        if self.offline or not self.announced:
                            click.echo(
                                "Grafana log collector is receiving Fred output."
                            )
                            self.announced = True
                        self.offline = False
            if closing:
                return
            try:
                await asyncio.wait_for(self.closing.wait(), timeout=0.25)
            except TimeoutError:
                # Recheck heartbeats and retry deadlines even when the stream is idle.
                pass
