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

from __future__ import annotations

import fcntl
import itertools
import json
import os
import random
import re
import select
import shutil
import socket
import subprocess
import sys
import termios
import textwrap
import threading
import time
import tty
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import click
from click.shell_completion import CompletionItem

from .task_runner import read_task_document, read_tasks, run_tasks

# ── Configuration ────────────────────────────────────────────────────────────

INSTALL_CHECKOUT = Path(__file__).resolve().parents[4]
PORT_RANGE = (9300, 9999)

PYTHON_SERVICES = ["fred-agents", "knowledge-flow-backend", "control-plane-backend"]
ALL_SERVICES = [*PYTHON_SERVICES, "frontend", "knowledge-flow-worker"]
SERVICE_DIRS = {
    "fred-agents": Path("apps/fred-agents"),
    "knowledge-flow-backend": Path("apps/knowledge-flow-backend"),
    "control-plane-backend": Path("apps/control-plane-backend"),
    "frontend": Path("apps/frontend"),
}

DEFAULT_PORTS = {
    "fred-agents": 8000,
    "knowledge-flow-backend": 8111,
    "control-plane-backend": 8222,
    "frontend": 5173,
    "knowledge-flow-worker": 9112,
}

# Distinct titlebar colors for worktree identification
TITLEBAR_COLORS = [
    "#6A1B9A",  # purple
    "#00838F",  # teal
    "#DF8C60",  # orange
    "#2E7D32",  # green
    "#AD1457",  # pink
    "#1565C0",  # blue
    "#F9A825",  # yellow
    "#4E342E",  # brown
    "#00695C",  # dark teal
    "#C62828",  # dark red
    "#4527A0",  # deep purple
    "#558B2F",  # light green
    "#E65100",  # deep orange
    "#0277BD",  # light blue
    "#6D4C41",  # dark brown
    "#283593",  # indigo
    "#00796B",  # teal 700
    "#7B1FA2",  # purple 700
    "#1B5E20",  # green 900
    "#880E4F",  # pink 900
]


# ── Output helpers ───────────────────────────────────────────────────────────

def step(msg: str) -> None:
    """Print a colored step indicator."""
    click.echo(click.style("▶ ", fg="cyan", bold=True) + msg)


def ok(msg: str) -> None:
    """Print a success line."""
    click.echo(click.style("✓ ", fg="green", bold=True) + msg)


def info(msg: str) -> None:
    """Print an indented info line."""
    click.echo("  " + click.style("·", fg="bright_black") + " " + msg)


class Spinner:
    """Context manager that shows an animated spinner while work is running."""

    FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

    def __init__(self, msg: str):
        self._msg = msg
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._spin, daemon=True)

    def _spin(self) -> None:
        for frame in itertools.cycle(self.FRAMES):
            if self._stop.is_set():
                break
            sys.stderr.write(f"\r{click.style(frame, fg='cyan', bold=True)} {self._msg}")
            sys.stderr.flush()
            time.sleep(0.08)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *_):
        self._stop.set()
        self._thread.join()
        sys.stderr.write("\r\033[K")  # clear the spinner line
        sys.stderr.flush()


def _read_key() -> str:
    """Read one keypress in raw mode, folding arrow-key escape sequences into one string."""
    fd = sys.stdin.fileno()
    old = termios.tcgetattr(fd)
    try:
        # TCSADRAIN (not the default TCSAFLUSH) so keys typed during a redraw are not discarded.
        # os.read (not sys.stdin.read) so escape-sequence bytes stay visible to select().
        tty.setraw(fd, termios.TCSADRAIN)
        key = os.read(fd, 1).decode(errors="replace")
        # Arrow keys arrive as "\x1b[A".."\x1b[D"; a bare Esc has no follow-up bytes
        if key == "\x1b" and select.select([fd], [], [], 0.05)[0]:
            key += os.read(fd, 1).decode(errors="replace")
            if key.endswith("[") and select.select([fd], [], [], 0.05)[0]:
                key += os.read(fd, 1).decode(errors="replace")
        return key
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, old)


def multi_select(options: list[str]) -> list[int] | None:
    """Interactive checklist: ↑/↓ move, space toggles, enter confirms.

    Returns the selected indices, or None if cancelled (q, Esc, Ctrl+C).
    """
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise click.ClickException("Interactive selection requires a terminal")

    selected = [False] * len(options)
    cursor = 0
    footer = click.style("  ↑/↓ move · space toggle · a all · enter confirm · q cancel", fg="bright_black")

    sys.stdout.write("\x1b[?25l")  # hide cursor
    try:
        first = True
        while True:
            if not first:
                sys.stdout.write(f"\x1b[{len(options) + 1}A")  # move back up to redraw in place
            first = False
            for i, opt in enumerate(options):
                pointer = click.style("❯", fg="cyan", bold=True) if i == cursor else " "
                box = click.style("◉", fg="green", bold=True) if selected[i] else "◯"
                label = click.style(opt, bold=True) if i == cursor else opt
                sys.stdout.write(f"\r\x1b[K {pointer} {box} {label}\n")
            sys.stdout.write(f"\r\x1b[K{footer}\n")
            sys.stdout.flush()

            key = _read_key()
            if key in ("\x1b[A", "k"):
                cursor = (cursor - 1) % len(options)
            elif key in ("\x1b[B", "j"):
                cursor = (cursor + 1) % len(options)
            elif key == " ":
                selected[cursor] = not selected[cursor]
            elif key == "a":
                everything_on = all(selected)
                selected = [not everything_on] * len(options)
            elif key in ("\r", "\n"):
                return [i for i, on in enumerate(selected) if on]
            elif key in ("q", "\x1b", "\x03"):
                return None
    finally:
        sys.stdout.write("\x1b[?25h")  # restore cursor
        sys.stdout.flush()


# ── Helpers ──────────────────────────────────────────────────────────────────


def run(cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    """Run a command, raising on failure."""
    return subprocess.run(cmd, check=True, **kwargs)


def run_quiet(cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    """Run a command silently."""
    return subprocess.run(cmd, check=True, capture_output=True, text=True, **kwargs)


def service_dir(service: str) -> Path:
    """Return the repository-relative directory for one service name."""

    return SERVICE_DIRS.get(service, Path(service))


@dataclass(frozen=True)
class Worktree:
    path: Path
    branch: str | None
    locked: bool

    @property
    def label(self) -> str:
        return self.branch or f"{self.path} (detached HEAD)"


def git_worktrees(cwd: Path) -> list[Worktree]:
    listing = run_quiet(["git", "worktree", "list", "--porcelain", "-z"], cwd=cwd).stdout
    worktrees = []
    for record in listing.split("\0\0"):
        fields = dict(field.partition(" ")[::2] for field in record.split("\0") if field)
        if "worktree" in fields and "prunable" not in fields and "bare" not in fields:
            worktrees.append(
                Worktree(
                    Path(fields["worktree"]).resolve(),
                    fields.get("branch", "").removeprefix("refs/heads/") or None,
                    "locked" in fields,
                )
            )
    return worktrees


def repository_worktrees() -> list[Worktree]:
    for location in (Path.cwd(), INSTALL_CHECKOUT):
        try:
            worktrees = git_worktrees(location)
        except (OSError, subprocess.CalledProcessError):
            continue
        if worktrees and (worktrees[0].path / "apps/fred-agents").is_dir():
            return worktrees
    raise click.ClickException("Run wtf from a Fred checkout, or install it in editable mode.")


def main_checkout() -> Path:
    return repository_worktrees()[0].path


def current_worktree(*, linked_only: bool = True) -> Worktree:
    cwd = Path.cwd().resolve()
    worktrees = repository_worktrees()
    candidates = worktrees[1:] if linked_only else worktrees
    for worktree in sorted(candidates, key=lambda checkout: len(checkout.path.parts), reverse=True):
        if cwd.is_relative_to(worktree.path):
            return worktree
    raise click.ClickException("Run this command inside a linked Fred worktree.")


def resolve_worktree(target: str) -> Worktree:
    path = Path(target).expanduser().resolve()
    for worktree in repository_worktrees()[1:]:
        if target == worktree.branch or path == worktree.path:
            return worktree
    raise click.ClickException(f"No linked Fred worktree matches {target!r}. Use wtf list.")


def existing_worktree_dirs() -> list[Path]:
    return [worktree.path for worktree in repository_worktrees()[1:]]


def worktree_metadata_path(wt: Path, name: str) -> Path:
    """Resolve a file in this checkout's Git metadata."""
    location = run_quiet(
        ["git", "rev-parse", "--path-format=absolute", "--git-path", name], cwd=wt
    ).stdout.strip()
    return Path(location)


@contextmanager
def worktree_lock(wt: Path, name: str, *, wait: bool = True):
    """Serialize wtf operations that update or use local service configuration."""
    with worktree_metadata_path(wt, name).open("a") as lock:
        try:
            flags = fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB
            fcntl.flock(lock, flags)
        except BlockingIOError as error:
            raise click.ClickException(f"A service setup or run is already active for {wt}.") from error
        yield


def reserved_ports(wt: Path) -> set[int]:
    used = set()
    for checkout in existing_worktree_dirs():
        ports_file = checkout / "PORTS.md"
        if checkout != wt and ports_file.is_file():
            used.update(int(port) for port in re.findall(r"localhost:(\d+)", ports_file.read_text()))
    return used


def find_free_port(used: set[int]) -> int:
    """Reserve a port available on this host and in the Fred worktree registry."""
    start, end = PORT_RANGE
    candidates = list(range(start, end + 1))
    random.shuffle(candidates)

    for port in candidates:
        if port in used:
            continue
        # Check if the port is actually free on the OS
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                used.add(port)
                return port
            except OSError:
                continue

    raise click.ClickException(f"Could not find a free port in range {PORT_RANGE}")


def pick_color() -> str:
    """Pick a random color not already used by another worktree."""
    used: set[str] = set()
    for wt in existing_worktree_dirs():
        workspace_file = wt / ".vscode" / "fred.code-workspace"
        if workspace_file.exists():
            try:
                content = workspace_file.read_text()
                clean = re.sub(r",\s*([}\]])", r"\1", content)
                settings = json.loads(clean).get("settings", {})
                color = settings.get("workbench.colorCustomizations", {}).get("titleBar.activeBackground")
                if color:
                    used.add(color)
            except (json.JSONDecodeError, KeyError):
                # Workspace file is malformed or missing expected keys — skip it
                click.echo(f"[DEBUG] Skipping unreadable workspace file: {workspace_file}", err=True)

    available = [c for c in TITLEBAR_COLORS if c not in used]
    pool = available if available else TITLEBAR_COLORS
    return random.choice(pool)


def complete_worktree_branch(ctx, param, incomplete: str) -> list[CompletionItem]:
    """Autocomplete existing worktree branch names."""
    try:
        worktrees = repository_worktrees()[1:]
    except click.ClickException:
        return []
    choices = (worktree.branch or str(worktree.path) for worktree in worktrees)
    return [CompletionItem(choice) for choice in choices if choice.startswith(incomplete)]


def complete_git_branch(_ctx, _param, incomplete: str) -> list[CompletionItem]:
    """Autocomplete git branch names (local + remote) from the repo."""
    result = subprocess.run(
        ["git", "branch", "--all", "--format=%(refname:short)"],
        cwd=main_checkout(),
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        return []
    branches = [
        b.removeprefix("origin/")
        for b in result.stdout.splitlines()
        if not b.startswith("HEAD")
    ]
    # Deduplicate while preserving order
    seen: set[str] = set()
    unique = [b for b in branches if not (b in seen or seen.add(b))]  # type: ignore[func-returns-value]
    return [CompletionItem(b) for b in unique if b.startswith(incomplete)]


def complete_provider(_ctx, _param, incomplete: str) -> list[CompletionItem]:
    """Autocomplete provider names from use-<provider> targets in the root Makefile."""
    makefile = main_checkout() / "Makefile"
    if not makefile.exists():
        return []
    providers = re.findall(r"^use-([a-z0-9_-]+):", makefile.read_text(), re.MULTILINE)
    return [CompletionItem(p) for p in providers if p.startswith(incomplete)]


def complete_vscode_task(ctx, _param, incomplete: str) -> list[CompletionItem]:
    """Autocomplete task labels from this checkout's tasks.json."""
    try:
        root = main_checkout() if ctx.info_name == "create" else current_worktree(linked_only=False).path
        return [CompletionItem(label) for label in read_tasks(root) if label.startswith(incomplete)]
    except click.ClickException:
        return []


def slugify_issue(issue_num: str) -> str:
    """Fetch a GitHub issue title and create a branch-name slug."""
    result = run_quiet(["gh", "issue", "view", issue_num, "--json", "title", "-q", ".title"])
    title = result.stdout.strip()
    slug = re.sub(r"[^a-z0-9]+", "-", f"{issue_num}-{title}".lower()).strip("-")[:60]
    return slug


# ── VSCode config generators ────────────────────────────────────────────────


def color_customizations(color: str) -> dict:
    return {
        "workbench.colorCustomizations": {
            "titleBar.activeBackground": color,
            "titleBar.activeForeground": "#FFFFFF",
            "titleBar.inactiveBackground": f"{color}CC",
            "titleBar.inactiveForeground": "#FFFFFFAA",
            "statusBar.background": color,
            "statusBar.foreground": "#FFFFFF",
        }
    }


def patch_workspace_file(wt: Path, color: str, branch: str) -> None:
    """Inject color customizations and window title into the .code-workspace settings block."""
    workspace_file = wt / ".vscode" / "fred.code-workspace"
    if not workspace_file.exists():
        raise click.ClickException(f"Workspace file not found: {workspace_file}")

    # Strip trailing commas so standard json can parse it
    content = workspace_file.read_text()
    clean = re.sub(r",\s*([}\]])", r"\1", content)
    workspace = json.loads(clean)

    workspace.setdefault("settings", {}).update(color_customizations(color))
    workspace["settings"]["window.title"] = f"fred [{branch}]${{dirty}}"
    workspace_file.write_text(json.dumps(workspace, indent="\t") + "\n")


def patch_launch_json(wt: Path, ports: dict[str, int]) -> None:
    """Patch .vscode/launch.json: replace default ports with worktree ports in args arrays."""
    launch_file = wt / ".vscode" / "launch.json"
    if not launch_file.exists():
        return

    # Strip trailing commas so standard json can parse it
    content = launch_file.read_text()
    clean = re.sub(r",\s*([}\]])", r"\1", content)
    launch = json.loads(clean)

    port_map = {str(DEFAULT_PORTS[svc]): str(ports[svc]) for svc in PYTHON_SERVICES}

    for config in launch.get("configurations", []):
        args = config.get("args", [])
        for i, arg in enumerate(args):
            if arg == "--port" and i + 1 < len(args) and args[i + 1] in port_map:
                args[i + 1] = port_map[args[i + 1]]

    launch_file.write_text(json.dumps(launch, indent=2) + "\n")


def task_with_ports(task: dict, ports: dict[str, int]) -> dict:
    """Apply the worktree ports to a task without changing its command structure."""
    options = task.get("options", {})
    args = task.get("args", [])
    command = task.get("command")
    if not isinstance(options, dict) or not isinstance(options.get("env", {}), dict):
        return task
    if not isinstance(args, list) or not all(isinstance(arg, str) for arg in args):
        return task

    for service, default in DEFAULT_PORTS.items():
        port = ports[service]
        pattern = rf"(?<=:){default}(?![0-9])|(?<=PORT=){default}(?![0-9])"
        args = [re.sub(pattern, str(port), arg) for arg in args]
        if isinstance(command, str):
            command = re.sub(pattern, str(port), command)

    env = dict(options.get("env", {}))
    cwd = str(options.get("cwd", "")).rstrip("/")
    if cwd.endswith("/apps/frontend"):
        env.update(
            VITE_PORT=str(ports["frontend"]),
            FRED_LOCAL_VITE_HOST="127.0.0.1",
            VITE_BACKEND_URL=f"http://127.0.0.1:{ports['fred-agents']}",
            VITE_BACKEND_URL_FRED_AGENTS=f"http://127.0.0.1:{ports['fred-agents']}",
            VITE_BACKEND_URL_KNOWLEDGE=f"http://127.0.0.1:{ports['knowledge-flow-backend']}",
            VITE_BACKEND_URL_CONTROL_PLANE=f"http://127.0.0.1:{ports['control-plane-backend']}",
        )
    if any(arg.startswith("PORT=") for arg in args):
        env.setdefault("HOST", "127.0.0.1")
    if any(arg == "run-worker" for arg in args) and cwd.endswith("/apps/knowledge-flow-backend"):
        env["KF_WORKER_METRICS_PORT"] = str(ports["knowledge-flow-worker"])

    result = dict(task)
    if command is not None:
        result.update(command=command, args=args, options={**options, "env": env})
    return result


def patch_vscode_tasks(wt: Path, ports: dict[str, int], autorun_task: str | None) -> None:
    """Save worktree-specific task options for the optional VS Code workspace setup."""
    document = read_task_document(wt)
    tasks = [task_with_ports(task, ports) for task in document["tasks"]]
    if autorun_task:
        selected = next((task for task in tasks if task["label"] == autorun_task), None)
        if selected is None:
            raise click.ClickException(f"Task {autorun_task!r} is missing from .vscode/tasks.json.")
        selected["runOptions"] = {**selected.get("runOptions", {}), "runOn": "folderOpen"}
    (wt / ".vscode/tasks.json").write_text(json.dumps({**document, "tasks": tasks}, indent=2) + "\n")


# Include both API profiles and standalone worker configs so cross-service URLs use the worktree ports.
INTER_SERVICE_CONFIGS = [
    *[f"{service_dir(svc)}/config/configuration.yaml" for svc in PYTHON_SERVICES],
    *[f"{service_dir(svc)}/config/configuration_prod.yaml" for svc in PYTHON_SERVICES],
    "apps/knowledge-flow-backend/config/configuration_worker.yaml",
    "apps/control-plane-backend/config/configuration_worker.yaml",
]


def inter_service_config_paths(wt: Path) -> list[Path]:
    """Return the existing config files whose cross-service ports must be rewritten."""

    return [wt / p for p in INTER_SERVICE_CONFIGS if (wt / p).exists()]


def worktree_skip_paths(wt: Path) -> list[str]:
    """Return the list of worktree-local config paths that should be hidden from git status."""
    paths = [
        *INTER_SERVICE_CONFIGS,
        f"{service_dir('fred-agents')}/config/models_catalog.yaml",
        ".vscode/tasks.json",
        ".vscode/launch.json",
        ".vscode/fred.code-workspace",
    ]
    return [p for p in paths if (wt / p).exists()]


def hide_config_files(wt: Path) -> None:
    """Mark worktree-local config files as skip-worktree so they don't show in git status."""
    existing = worktree_skip_paths(wt)
    if existing:
        run_quiet(["git", "update-index", "--skip-worktree", *existing], cwd=wt)


def read_ports_md(wt: Path, *, allow_legacy: bool = False) -> dict[str, int]:
    """Parse PORTS.md and return a {service: port} dict."""
    ports_file = wt / "PORTS.md"
    if not ports_file.exists():
        raise click.ClickException(f"PORTS.md not found in {wt} — cannot read port allocation")
    content = ports_file.read_text()
    service_patterns = {
        "fred-agents": r"Fred Agents\s*\|\s*(\d+)",
        "knowledge-flow-backend": r"Knowledge Flow Backend\s*\|\s*(\d+)",
        "control-plane-backend": r"Control Plane Backend\s*\|\s*(\d+)",
        "frontend": r"Frontend\s*\|\s*(\d+)",
        "knowledge-flow-worker": r"Knowledge Flow Worker\s*\|\s*(\d+)",
    }
    ports: dict[str, int] = {}
    for svc, pattern in service_patterns.items():
        m = re.search(pattern, content)
        if not m:
            if allow_legacy and svc == "knowledge-flow-worker":
                continue
            raise click.ClickException(f"Missing {svc} port in {ports_file}. Run wtf setup.")
        ports[svc] = int(m.group(1))
    if len(set(ports.values())) != len(ports) or any(not 1 <= port <= 65535 for port in ports.values()):
        raise click.ClickException(f"Invalid or duplicate ports in {ports_file}.")
    return ports


def warn_unpatched_default_ports(wt: Path, ports: dict[str, int]) -> None:
    """Warn about service config files still pointing at a default port after patching.

    A leftover default port means the worktree would talk to the main checkout's
    services instead of its own. This is the failure mode that went unnoticed when
    fred-agents was added, so surface it loudly rather than letting it fail at runtime.
    """
    default_ports = {str(p): svc for svc, p in DEFAULT_PORTS.items()}
    # Only ports we actually reallocated are stale; a service left on its default is fine.
    stale = {p: svc for p, svc in default_ports.items() if ports[svc] != int(p)}
    if not stale:
        return

    findings: list[str] = []
    for cfg in inter_service_config_paths(wt):
        try:
            content = cfg.read_text()
        except OSError:
            continue
        for port, svc in stale.items():
            if re.search(rf"(?:localhost|127\.0\.0\.1):{port}(?![0-9])", content):
                findings.append(f"{cfg.relative_to(wt)} still references port {port} ({svc})")

    if findings:
        click.echo(
            click.style("! ", fg="yellow", bold=True)
            + "Config still references default ports — these may hit the main checkout:"
        )
        for f in findings:
            info(f)


def disable_prometheus_exporter(content: str) -> str:
    """Disable the local exporter even if comments or an address precede its port."""
    pattern = re.compile(
        r"(?P<header>^observability:[^\n]*\n(?:^ +[^\n]*\n|^\n)*?"
        r"^  kpi:[^\n]*\n(?:^ {3,}[^\n]*\n|^\n)*?"
        r"^    prometheus:[^\n]*\n)"
        r"(?P<body>(?:^ {5,}[^\n]*(?:\n|$)|^\n)*)",
        re.MULTILINE,
    )

    def disable(match: re.Match[str]) -> str:
        body = match["body"]
        setting = re.compile(r"^(      enabled:[ \t]*)[^#\s]+", re.MULTILINE)
        if setting.search(body):
            return match["header"] + setting.sub(r"\1false", body)
        return f"{match['header']}      enabled: false\n{body}"

    return pattern.sub(disable, content)


def patch_backend_configs(wt: Path, ports: dict[str, int]) -> None:
    """Route backend calls to sibling services in this worktree."""
    dirty: set[str] = set()
    for flag in ([], ["--cached"]):
        diff = run_quiet(["git", "diff", "--name-only", "-z", *flag, "--", *INTER_SERVICE_CONFIGS], cwd=wt)
        dirty.update(diff.stdout.split("\0"))

    tracked = run_quiet(["git", "ls-files", "-z", "--", *INTER_SERVICE_CONFIGS], cwd=wt).stdout.split("\0")
    changed = []
    for cfg_path in inter_service_config_paths(wt):
        content = cfg_path.read_text()
        patched = content
        for service, default in DEFAULT_PORTS.items():
            patched = re.sub(
                rf"((?:localhost|127\.0\.0\.1):){default}(?![0-9])",
                rf"\g<1>{ports[service]}",
                patched,
            )
        patched = disable_prometheus_exporter(patched)
        if patched != content:
            cfg_path.write_text(patched)
            relative = str(cfg_path.relative_to(wt))
            if relative in tracked and relative not in dirty:
                changed.append(relative)
    if changed:
        run_quiet(["git", "update-index", "--skip-worktree", "--", *changed], cwd=wt)
    warn_unpatched_default_ports(wt, ports)


def copy_env_files(wt: Path, source: Path) -> None:
    """Copy missing env files without replacing worktree-specific credentials."""
    env_paths = [
        Path(".env"),
        Path("apps/frontend/.env.local"),
        *(service_dir(service) / "config/.env" for service in PYTHON_SERVICES),
    ]
    for relative in env_paths:
        src, dst = source / relative, wt / relative
        if not src.is_file() or dst.exists() or not dst.parent.is_dir():
            continue
        ignored = subprocess.run(
            ["git", "check-ignore", "--quiet", "--", str(relative)], cwd=wt, check=False
        )
        if ignored.returncode != 0:
            continue
        with src.open("rb") as source_file:
            try:
                fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                continue
            try:
                with os.fdopen(fd, "wb") as target:
                    shutil.copyfileobj(source_file, target)
            except OSError:
                dst.unlink()
                raise
        info(f"Copied {relative}")


def prepare_worktree(
    wt: Path, label: str, *, vscode: bool = False, autorun_task: str | None = None
) -> dict[str, int]:
    """Reuse the worktree allocation and serialize new port reservations across checkouts."""
    source = main_checkout()
    with worktree_lock(wt, "fred-wtf-services", wait=False), worktree_lock(source, "fred-wtf-setup"):
        pending = worktree_metadata_path(wt, "fred-wtf-setup-pending")
        pending.touch()
        copy_env_files(wt, source)
        ports_file = wt / "PORTS.md"
        ports = read_ports_md(wt, allow_legacy=True) if ports_file.is_file() else {}
        used = reserved_ports(wt) | set(ports.values())
        for service in ALL_SERVICES:
            if service not in ports:
                ports[service] = find_free_port(used)
        # Keep the allocation across retries if a subsequent patch fails.
        output = generate_ports_md(label, ports)
        if not ports_file.is_file() or ports_file.read_text() != output:
            temporary = ports_file.with_suffix(".md.tmp")
            temporary.write_text(output)
            temporary.replace(ports_file)

        patch_backend_configs(wt, ports)
        if vscode or autorun_task:
            patch_vscode_tasks(wt, ports, autorun_task)
            patch_workspace_file(wt, pick_color(), label)
            patch_launch_json(wt, ports)
            hide_config_files(wt)
        pending.unlink()
    return ports


def open_vscode(wt: Path) -> None:
    """Open the VSCode workspace of a worktree."""
    workspace_file = wt / ".vscode" / "fred.code-workspace"
    if not workspace_file.exists():
        raise click.ClickException(f"Workspace file not found: {workspace_file}")

    step("Opening VSCode...")
    subprocess.Popen(
        ["code", str(workspace_file)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    ok(f"VSCode opened: {workspace_file}")


def _claude_terminal_command(wt: Path) -> list[str] | None:
    """Build the command that opens a new terminal window at `wt` running `claude`."""
    terminal_env = os.environ.get("TERMINAL")
    candidates: list[tuple[str, list[str]]] = []
    if terminal_env:
        candidates.append((terminal_env, [terminal_env, "-e", "claude"]))
    candidates += [
        ("ghostty", ["ghostty", f"--working-directory={wt}", "-e", "claude"]),
        ("terminator", ["terminator", f"--working-directory={wt}", "-x", "claude"]),
        ("gnome-terminal", ["gnome-terminal", f"--working-directory={wt}", "--", "claude"]),
        ("konsole", ["konsole", "--workdir", str(wt), "-e", "claude"]),
        ("xfce4-terminal", ["xfce4-terminal", f"--working-directory={wt}", "-x", "claude"]),
        ("kitty", ["kitty", "--directory", str(wt), "claude"]),
        ("alacritty", ["alacritty", "--working-directory", str(wt), "-e", "claude"]),
        ("wezterm", ["wezterm", "start", "--cwd", str(wt), "--", "claude"]),
        ("xterm", ["xterm", "-e", "claude"]),
    ]
    for binary, cmd in candidates:
        if shutil.which(binary):
            return cmd
    return None


def open_claude_terminal(wt: Path) -> None:
    """Open a new terminal window in the worktree with `claude` started."""
    cmd = _claude_terminal_command(wt)
    if cmd is None:
        click.echo(
            click.style("! ", fg="yellow", bold=True)
            + "No terminal emulator found — set $TERMINAL or start claude manually:\n"
            + f"    cd {wt} && claude"
        )
        return

    step("Opening claude terminal...")
    subprocess.Popen(
        cmd,
        cwd=wt,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    ok(f"Claude terminal opened in {wt}")


def generate_ports_md(branch: str, ports: dict[str, int]) -> str:
    return textwrap.dedent(f"""\
        # Worktree: {branch}

        | Service                 | Port  | URL                                                          |
        |-------------------------|-------|--------------------------------------------------------------|
        | Fred Agents             | {ports["fred-agents"]} | http://localhost:{ports["fred-agents"]}/agentic/v1/docs                 |
        | Knowledge Flow Backend  | {ports["knowledge-flow-backend"]} | http://localhost:{ports["knowledge-flow-backend"]}/knowledge-flow/v1/docs       |
        | Control Plane Backend   | {ports["control-plane-backend"]} | http://localhost:{ports["control-plane-backend"]}/control-plane/v1/docs         |
        | Frontend                | {ports["frontend"]} | http://localhost:{ports["frontend"]}                                     |
        | Knowledge Flow Worker   | {ports["knowledge-flow-worker"]} | http://localhost:{ports["knowledge-flow-worker"]}/metrics                              |
    """)


# ── Commands ─────────────────────────────────────────────────────────────────

_WORKTREE_COMMANDS = {"show-hidden-files", "hide-config-files", "setup", "run"}


class _GroupedGroup(click.Group):
    """click.Group that renders commands in two labelled sections in --help."""

    def format_commands(self, ctx: click.Context, formatter: click.HelpFormatter) -> None:
        global_cmds: list[tuple[str, str]] = []
        worktree_cmds: list[tuple[str, str]] = []

        for name in self.list_commands(ctx):
            cmd = self.commands.get(name)
            if cmd is None or cmd.hidden:
                continue
            help_text = cmd.get_short_help_str(limit=formatter.width or 80)
            (worktree_cmds if name in _WORKTREE_COMMANDS else global_cmds).append((name, help_text))

        if global_cmds:
            with formatter.section("Global commands"):
                formatter.write_dl(global_cmds)
        if worktree_cmds:
            with formatter.section("Worktree commands (run from inside a worktree)"):
                formatter.write_dl(worktree_cmds)


@click.group(cls=_GroupedGroup)
def cli():
    """Manage git worktrees for parallel Fred development."""



@cli.command()
@click.argument("branch", required=False, shell_complete=complete_git_branch)
@click.option("--from-issue", type=str, help="Create branch name from a GitHub issue number")
@click.option(
    "-p",
    "--provider",
    type=str,
    default=None,
    shell_complete=complete_provider,
    help="Configure a specific LLM provider in the worktree (e.g. mistral)",
)
@click.option(
    "-t",
    "--autorun-task",
    type=str,
    default=None,
    shell_complete=complete_vscode_task,
    help="VSCode task label from the selected branch to run when the worktree is opened",
)
@click.option(
    "-f",
    "--from-branch",
    type=str,
    default=None,
    shell_complete=complete_git_branch,
    help="Source branch to create the new branch from (defaults to current HEAD)",
)
@click.option(
    "--claude/--no-claude",
    default=True,
    help="Open a new terminal with claude started in the worktree (default: on)",
)
@click.option(
    "--code/--no-code",
    default=False,
    help="Open the VSCode workspace (default: off)",
)
def create(
    branch: str | None,
    from_issue: str | None,
    provider: str | None,
    autorun_task: str | None,
    from_branch: str | None,
    claude: bool,
    code: bool,
):
    """Create a new worktree with full dev environment."""
    # Resolve branch name
    if from_issue and not branch:
        step(f"Fetching issue #{from_issue}...")
        branch = slugify_issue(from_issue)
        ok(f"Branch name: {click.style(branch, fg='yellow')}")

    if not branch:
        raise click.UsageError("Provide a branch name or --from-issue <num>")

    root = main_checkout()
    wt = root.parent / f"fred-wt-{branch.replace('/', '-')}"
    if wt.exists():
        raise click.ClickException(f"Worktree already exists: {wt}")

    # Create worktree
    step(f"Creating worktree at {click.style(str(wt), fg='yellow')}...")
    os.chdir(root)

    branch_exists_local = subprocess.run(
        ["git", "show-ref", "--verify", f"refs/heads/{branch}"], capture_output=True
    ).returncode == 0
    branch_exists_remote = subprocess.run(
        ["git", "show-ref", "--verify", f"refs/remotes/origin/{branch}"], capture_output=True
    ).returncode == 0

    git_env = {**os.environ, "GIT_PAGER": "cat", "GIT_TERMINAL_PROMPT": "0"}

    # Parse --from-branch: accept "remote/branch" or bare "branch" (defaults to origin)
    from_ref: str | None = None
    if from_branch:
        if "/" in from_branch:
            remote, remote_branch = from_branch.split("/", 1)
        else:
            remote, remote_branch = "origin", from_branch
        with Spinner(f"Fetching latest {click.style(from_branch, fg='yellow')}..."):
            subprocess.run(["git", "fetch", remote, remote_branch], env=git_env, capture_output=True)
        ok(f"Fetched {remote}/{remote_branch}")
        from_ref = f"{remote}/{remote_branch}"

    try:
        if branch_exists_local:
            run(["git", "worktree", "add", str(wt), branch], env=git_env)
        elif branch_exists_remote:
            run(
                ["git", "worktree", "add", "--track", "-b", branch, str(wt), f"origin/{branch}"],
                env=git_env,
            )
        else:
            cmd = ["git", "worktree", "add", "-b", branch, str(wt)]
            if from_ref:
                cmd.append(from_ref)
            run(cmd, env=git_env)
    except subprocess.CalledProcessError:
        raise click.ClickException(f"git failed to create worktree for branch '{branch}' — see error above")

    # Configure the provider after copying the worktree env files.
    if provider:
        copy_env_files(wt, root)
        make_target = f"use-{provider}"
        step(f"Configuring provider {click.style(provider, fg='magenta')} (make {make_target})...")
        # Check if the target exists in the worktree Makefile; if not, use the one from the main checkout
        # so the target runs in the worktree directory (editing worktree files, not the main checkout)
        target_in_wt = subprocess.run(
            ["make", "--dry-run", make_target], cwd=wt, capture_output=True
        ).returncode == 0
        make_cmd = ["make", make_target] if target_in_wt else ["make", "-f", str(root / "Makefile"), make_target]
        run(make_cmd, cwd=wt)

    ports = prepare_worktree(wt, branch, vscode=True, autorun_task=autorun_task)

    # Open editor / claude terminal
    if code:
        open_vscode(wt)
    if claude:
        open_claude_terminal(wt)

    # Summary
    w = 54
    bar = click.style("━" * w, fg="green", bold=True)
    click.echo()
    click.echo(bar)
    click.echo(click.style(f"  🌿 Worktree ready: {branch}", fg="green", bold=True))
    click.echo(bar)
    click.echo(f"  {click.style('Dir:', bold=True)}      {wt}")
    click.echo(f"  {click.style('Agents:', bold=True)}   " + click.style(f"http://localhost:{ports['fred-agents']}/agentic/v1/docs", fg="cyan"))
    click.echo(f"  {click.style('KF:', bold=True)}        " + click.style(f"http://localhost:{ports['knowledge-flow-backend']}/knowledge-flow/v1/docs", fg="cyan"))
    click.echo(f"  {click.style('CP:', bold=True)}        " + click.style(f"http://localhost:{ports['control-plane-backend']}/control-plane/v1/docs", fg="cyan"))
    click.echo(f"  {click.style('Frontend:', bold=True)} " + click.style(f"http://localhost:{ports['frontend']}", fg="cyan"))
    click.echo()
    click.echo(f"  {click.style('▶', fg='yellow')} Ctrl+Shift+P › Tasks: Run Task")
    click.echo(bar)


def remove_worktree_and_branch(worktree: Worktree, prune: bool) -> None:
    """Remove a linked Git worktree and offer to delete its merged branch."""
    root = main_checkout()
    try:
        run(["git", "worktree", "remove", str(worktree.path)], cwd=root)
    except subprocess.CalledProcessError as error:
        raise click.ClickException(f"Git could not remove {worktree.path}.") from error
    ok(f"Worktree removed: {worktree.path}")

    branch = worktree.branch
    if branch:
        merged = run_quiet(["git", "branch", "--merged", "--format=%(refname:short)"], cwd=root)
        if branch in merged.stdout.splitlines() and (
            prune or click.confirm(f"Branch {branch!r} is fully merged. Delete it?", default=False)
        ):
            run(["git", "branch", "-d", branch], cwd=root)
            ok(f"Branch deleted: {branch}")


@cli.command()
@click.argument("branch_or_path", shell_complete=complete_worktree_branch)
@click.option("-p", "--prune", is_flag=True, help="Delete the branch without confirmation if fully merged")
def remove(branch_or_path: str, prune: bool):
    """Remove a linked worktree by branch or path."""
    worktree = resolve_worktree(branch_or_path)
    if Path.cwd().resolve().is_relative_to(worktree.path):
        raise click.ClickException("Leave the worktree before removing it.")
    remove_worktree_and_branch(worktree, prune)


@cli.command()
@click.option("-p", "--prune", is_flag=True, help="Delete fully merged branches without confirmation")
def clean(prune: bool):
    """Interactively remove linked worktrees and optionally prune merged branches."""
    cwd = Path.cwd().resolve()
    worktrees = [wt for wt in repository_worktrees()[1:] if not (wt.locked or cwd.is_relative_to(wt.path))]
    if not worktrees:
        info("No removable worktrees found.")
        return

    picked = multi_select([worktree.label for worktree in worktrees])
    if not picked or not click.confirm(f"Remove {len(picked)} selected worktree(s)?", default=False):
        return
    for index in picked:
        remove_worktree_and_branch(worktrees[index], prune)


@cli.command(name="list")
def list_worktrees():
    """List linked Fred worktrees, including detached checkouts."""
    worktrees = repository_worktrees()[1:]
    if not worktrees:
        info("No linked Fred worktrees found.")
    for worktree in worktrees:
        click.echo(worktree.label)
        info(str(worktree.path))
        ports_file = worktree.path / "PORTS.md"
        if ports_file.is_file():
            for url in re.findall(r"http://localhost:\d+\S*", ports_file.read_text()):
                info(url)


@cli.command(name="open")
@click.argument("branch_or_path", shell_complete=complete_worktree_branch)
@click.option(
    "--claude/--no-claude",
    default=True,
    help="Open a new terminal with claude started in the worktree (default: on)",
)
@click.option(
    "--code/--no-code",
    default=False,
    help="Open the VSCode workspace (default: off)",
)
def open_worktree(branch_or_path: str, claude: bool, code: bool):
    """Open a linked worktree by branch or path."""
    path = resolve_worktree(branch_or_path).path
    if code:
        open_vscode(path)
    if claude:
        open_claude_terminal(path)


@cli.command(name="show-hidden-files")
def show_hidden_files():
    """Remove skip-worktree so patched config files appear in git status."""
    worktree = current_worktree()
    wt, branch = worktree.path, worktree.label

    existing = worktree_skip_paths(wt)
    if not existing:
        ok("No skip-worktree files found — nothing to unhide")
        return

    run_quiet(["git", "update-index", "--no-skip-worktree", *existing], cwd=wt)
    ok(f"Unhidden {len(existing)} file(s) from git status ({branch})")
    for p in existing:
        info(p)


@cli.command(name="hide-config-files")
def hide_config_files_cmd():
    """Re-apply skip-worktree on patched config files so they are hidden from git status."""
    worktree = current_worktree()
    wt, branch = worktree.path, worktree.label

    existing = worktree_skip_paths(wt)
    if not existing:
        ok("No config files to hide")
        return

    hide_config_files(wt)
    ok(f"Hidden {len(existing)} file(s) from git status ({branch})")
    for p in existing:
        info(p)


@cli.command()
@click.option("--vscode", is_flag=True, help="Also configure the VS Code workspace and debugger.")
@click.option(
    "-t", "--autorun-task", shell_complete=complete_vscode_task,
    help="Configure VS Code to run this task when the folder opens.",
)
def setup(vscode: bool, autorun_task: str | None):
    """Copy local env files and configure the ports of the current linked worktree."""
    worktree = current_worktree()
    prepare_worktree(worktree.path, worktree.label, vscode=vscode, autorun_task=autorun_task)
    ok(f"Worktree ready. Service ports are in {worktree.path / 'PORTS.md'}.")


@cli.command(name="run")
@click.argument("task", required=False, shell_complete=complete_vscode_task)
@click.option("--grafana", is_flag=True, help="Stream output and status to local Grafana.")
@click.option(
    "--alloy-port", type=click.IntRange(1, 65535), default=12346,
    envvar="FRED_WORKTREE_LOG_PORT", show_default=True, help="Local Alloy push port.",
)
@click.option(
    "--grafana-port", type=click.IntRange(1, 65535), default=3002,
    envvar="GRAFANA_PORT", show_default=True, help="Local Grafana web port.",
)
def run_worktree(task: str | None, grafana: bool, alloy_port: int, grafana_port: int):
    """Run the default VS Code task, or a task selected by label. Ctrl+C stops it."""
    worktree = current_worktree(linked_only=False)
    with worktree_lock(worktree.path, "fred-wtf-services", wait=False):
        tasks = read_tasks(worktree.path)
        if worktree.path != main_checkout():
            pending = worktree_metadata_path(worktree.path, "fred-wtf-setup-pending")
            if pending.exists() or not (worktree.path / "PORTS.md").is_file():
                raise click.ClickException("Run wtf setup before starting services in this worktree.")
            ports = read_ports_md(worktree.path)
            tasks = {label: task_with_ports(spec, ports) for label, spec in tasks.items()}
        run_tasks(
            worktree.path,
            tasks,
            task,
            grafana_ports=(alloy_port, grafana_port) if grafana else None,
        )
