"""Run Fred's VS Code process tasks in one terminal."""

from __future__ import annotations

import asyncio
import json
import os
import re
import signal
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

import click

from .grafana import Grafana, State, describe_service

TASKS_PATH = Path(".vscode/tasks.json")
JSON_STRING = r'"(?:\\.|[^"\\])*"'
JSON_COMMENT = re.compile(JSON_STRING + r"|//[^\n]*|/\*[\s\S]*?\*/")
JSON_TRAILING_COMMA = re.compile(JSON_STRING + r"|,\s*(?=[}\]])")


def preserve_string(match: re.Match[str]) -> str:
    """Keep JSON string contents intact when removing JSONC syntax."""
    return match[0] if match[0].startswith('"') else " "


def read_task_document(root: Path) -> dict:
    """Load the tasks file in the form VS Code accepts."""
    try:
        text = (root / TASKS_PATH).read_text()
        document = json.loads(
            JSON_TRAILING_COMMA.sub(
                preserve_string, JSON_COMMENT.sub(preserve_string, text)
            )
        )
        if not isinstance(document, dict) or not isinstance(
            document.get("tasks"), list
        ):
            raise TypeError("expected a tasks list")
        return document
    except (OSError, ValueError, TypeError) as error:
        raise click.ClickException(
            f"Cannot read {root / TASKS_PATH}: {error}"
        ) from error


def read_tasks(root: Path) -> dict[str, dict]:
    """Index the current checkout's task definitions by label."""
    tasks = {}
    for task in read_task_document(root)["tasks"]:
        if not isinstance(task, dict) or not isinstance(task.get("label"), str):
            raise click.ClickException(
                "Each .vscode/tasks.json task must have a label."
            )
        label = task["label"]
        if label in tasks:
            raise click.ClickException(f"Duplicate VS Code task label {label!r}.")
        tasks[label] = task
    return tasks


@dataclass(frozen=True)
class Task:
    dependencies: tuple[str, ...]
    sequential: bool
    argv: tuple[str, ...]
    cwd: Path
    env: dict[str, str]


def build_plan(
    root: Path, tasks: dict[str, dict], label: str | None
) -> tuple[str, dict[str, Task]]:
    """Validate the selected task graph before running any commands."""
    if label is None:
        defaults = [
            name
            for name, spec in tasks.items()
            if isinstance(group := spec.get("group"), dict)
            and group.get("kind") == "build"
            and group.get("isDefault") is True
        ]
        if len(defaults) != 1:
            raise click.ClickException(
                "Select a task by label or set one default build task in .vscode/tasks.json."
            )
        label = defaults[0]

    plan: dict[str, Task] = {}
    visiting: set[str] = set()

    def expand(value: str) -> str:
        # Keep shell expansions in bash script arguments for bash to evaluate.
        return value.replace("${workspaceFolder}", str(root)).replace(
            "${workspaceFolderBasename}", root.name
        )

    def visit(name: str) -> None:
        if name in plan:
            return
        if name in visiting:
            raise click.ClickException(
                f"The VS Code task {name!r} has a circular dependency."
            )
        spec = tasks.get(name)
        if spec is None:
            raise click.ClickException(
                f"VS Code task {name!r} was not found in .vscode/tasks.json."
            )

        visiting.add(name)
        dependencies = spec.get("dependsOn", [])
        if isinstance(dependencies, str):
            dependencies = [dependencies]
        if not isinstance(dependencies, list) or not all(
            isinstance(dep, str) for dep in dependencies
        ):
            raise click.ClickException(
                f"Task {name!r} must use task labels in dependsOn."
            )
        order = spec.get("dependsOrder", "parallel")
        if order not in ("parallel", "sequence"):
            raise click.ClickException(
                f"Task {name!r} has an unsupported dependsOrder."
            )

        argv: tuple[str, ...] = ()
        cwd = root
        env: dict[str, str] = {}
        if command := spec.get("command"):
            args = spec.get("args", [])
            if (
                spec.get("type") != "process"
                or not isinstance(command, str)
                or not isinstance(args, list)
                or not all(isinstance(arg, str) for arg in args)
            ):
                raise click.ClickException(
                    f"Task {name!r} must use a process command with string arguments."
                )
            options = spec.get("options", {})
            directory = options.get("cwd", "") if isinstance(options, dict) else None
            variables = options.get("env", {}) if isinstance(options, dict) else None
            if (
                not isinstance(directory, str)
                or not isinstance(variables, dict)
                or not all(isinstance(value, str) for value in variables.values())
            ):
                raise click.ClickException(
                    f"Task {name!r} must use strings for cwd and env values."
                )
            argv = tuple(expand(word) for word in (command, *args))
            cwd = root / expand(directory)
            env = {key: expand(value) for key, value in variables.items()}
        elif not dependencies:
            raise click.ClickException(f"Task {name!r} has no command or dependencies.")

        for dependency in dependencies:
            visit(dependency)
        visiting.remove(name)
        plan[name] = Task(tuple(dependencies), order == "sequence", argv, cwd, env)

    visit(label)
    return label, plan


async def execute_plan(
    label: str, plan: dict[str, Task], grafana: Grafana | None = None
) -> None:
    """Supervise task process groups, including descendants left after a task fails."""
    active: dict[str, asyncio.Task] = {}
    processes: dict[int, asyncio.subprocess.Process] = {}
    captures: list[asyncio.Task] = []
    monitors: list[asyncio.Task] = []
    loop = asyncio.get_running_loop()
    supervisor = asyncio.current_task()
    assert supervisor is not None
    shutting_down = False

    def interrupt() -> None:
        if not shutting_down and not supervisor.cancelling():
            supervisor.cancel()

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        loop.add_signal_handler(sig, interrupt)
    publisher = asyncio.create_task(grafana.publish()) if grafana else None

    def schedule(name: str) -> asyncio.Task:
        if name not in active:
            active[name] = asyncio.create_task(execute(name))
        return active[name]

    async def execute(name: str) -> None:
        task = plan[name]
        if task.sequential:
            for dep in task.dependencies:
                await schedule(dep)
        else:
            await asyncio.gather(*(schedule(dep) for dep in task.dependencies))
        if not task.argv:
            return

        click.echo(f"Starting {name}")
        if grafana:
            grafana.state(name, State.STARTING)
        spawn = asyncio.create_task(
            asyncio.create_subprocess_exec(
                *task.argv,
                cwd=task.cwd,
                env={**os.environ, **task.env},
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE if grafana else None,
                stderr=asyncio.subprocess.STDOUT if grafana else None,
                start_new_session=True,
            )
        )
        try:
            process = await asyncio.shield(spawn)
        except asyncio.CancelledError:
            # Await an in-flight spawn so shutdown can find its process group.
            process = await spawn
            track(name, process)
            raise
        except OSError as error:
            if grafana:
                grafana.state(name, State.FAILED)
            raise click.ClickException(f"Cannot start {name!r}: {error}") from error

        track(name, process)
        if grafana:
            # With a pipe, wait() can wait for descendants holding stdout open.
            while process.returncode is None:
                await asyncio.sleep(0.1)
            code = process.returncode
        else:
            code = await process.wait()
        if grafana:
            grafana.state(name, State.FAILED if code else State.STOPPED)
        try:
            os.killpg(process.pid, 0)
        except ProcessLookupError:
            del processes[process.pid]
        if code:
            raise click.ClickException(f"Task {name!r} exited with status {code}.")

    def track(name: str, process: asyncio.subprocess.Process) -> None:
        processes[process.pid] = process
        if grafana and process.stdout is not None:
            captures.append(asyncio.create_task(grafana.capture(name, process.stdout)))
            monitors.append(asyncio.create_task(grafana.monitor(name, process)))

    def groups_with_processes(groups: set[int], sig: int) -> set[int]:
        remaining = set()
        for pid in groups:
            with suppress(ProcessLookupError):
                os.killpg(pid, sig)
                remaining.add(pid)
        return remaining

    try:
        await schedule(label)
    finally:
        shutting_down = True
        for running in active.values():
            if not running.done() and not running.cancelling():
                running.cancel()
        await asyncio.gather(*active.values(), return_exceptions=True)
        for monitor in monitors:
            monitor.cancel()
        await asyncio.gather(*monitors, return_exceptions=True)
        groups = groups_with_processes(set(processes), signal.SIGTERM)
        deadline = loop.time() + 5
        while groups and loop.time() < deadline:
            await asyncio.sleep(0.1)
            groups = groups_with_processes(groups, 0)
        groups_with_processes(groups, signal.SIGKILL)
        waits = [process.wait() for process in processes.values()]
        if grafana and publisher:
            with suppress(TimeoutError):
                await asyncio.wait_for(
                    asyncio.gather(*waits, *captures, return_exceptions=True), timeout=1
                )
            for task, state in grafana.states.items():
                if state != State.FAILED:
                    grafana.state(task, State.STOPPED)
            grafana.close()
            await publisher
            await asyncio.to_thread(grafana.mirror.join, 0.25)
        else:
            await asyncio.gather(*waits)
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            loop.remove_signal_handler(sig)


def run_tasks(
    root: Path,
    tasks: dict[str, dict],
    label: str | None,
    *,
    grafana_ports: tuple[int, int] | None = None,
) -> None:
    """Run the chosen VS Code graph until it exits or the terminal is interrupted."""
    selected, plan = build_plan(root, tasks, label)
    grafana = None
    if grafana_ports:
        services = {
            name: describe_service(
                name,
                root,
                task.cwd,
                task.argv,
                tracks_status=tasks[name].get("group") != "build",
            )
            for name, task in plan.items()
            if task.argv
        }
        grafana = Grafana(root, *grafana_ports, services)
        click.echo(f"Grafana dashboard: {grafana.url}")
    try:
        asyncio.run(execute_plan(selected, plan, grafana))
    except (KeyboardInterrupt, asyncio.CancelledError):
        click.echo("Stopped Fred tasks.")
