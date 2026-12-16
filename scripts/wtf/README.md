# Fred worktree tool

Run this from the repository root to install the CLI in editable mode.

```bash
make install-wtf
```

You can also run the version in the current checkout with
`uv run --no-project --with-editable ./scripts/wtf wtf <command>`.

## Prepare and run a worktree

- `wtf setup` prepares the linked Git worktree you are in, including detached
  checkouts created for PR review. It copies missing backend `.env` files,
  root `.env` and frontend `.env.local` from the main checkout when present.
  Existing files are kept. It records service ports in the ignored `PORTS.md`
  and reuses them when setup runs again.
- `wtf run` starts the default build task from the current checkout's
  [VS Code tasks](../../.vscode/tasks.json). This is **All Services [env local]**,
  which runs migrations before starting the three APIs, three workers and
  frontend. Use `wtf run 'All Services [env prod]'` to migrate and start the
  backends with `config/configuration_prod.yaml`.
  Press **Ctrl+C** in the running terminal to stop that invocation's services.
- `wtf setup --vscode` additionally configures worktree-local VS Code tasks,
  debugger ports and a distinct title bar. Add `--autorun-task '<label>'`
  to run a task when VS Code opens. Use this option before starting tasks
  directly in VS Code from a worktree created outside `wtf create`.

The runner supports the process tasks and task dependencies used by Fred. It
reads task commands, arguments, working directories and environment variables
from `tasks.json`. Both launchers use the same worktree port allocation.
Edit task definitions in `.vscode/tasks.json` in your source checkout.

Setup patches the backend YAML in the worktree and marks changed files
skip-worktree. Use `wtf show-hidden-files` before editing or committing those
files, and `wtf setup` after restoring the checked-in defaults. VS Code
workspace overrides also use skip-worktree when requested.

The service tasks expect the local infrastructure to be available. Migrations
run through the root Makefile run one at a time for the same OS user. Service listener ports and local URLs are isolated. Copied environment
files can still point to the same database, Temporal namespace and task queues.
Use separate infrastructure or worktree profiles when testing different schema
revisions or worker behavior that requires data or queue isolation.
See the [local testing guide](../../docs/swift/TESTING.md).

## Use from Codex desktop

Select **Worktree** and the **Fred** local environment when starting a chat.
Its setup runs `wtf setup`. Use the **Run Fred services** toolbar action to
start the default VS Code task in that chat's terminal. When reviewing an older
branch, the environment can use the updated CLI from the main checkout and
read the reviewed branch's task definitions. If you attach a
worktree that Git created separately, run `wtf setup` from its terminal once.

## View worktree logs and service status in Grafana

With the deployment factory's local `make logging-up` stack running, use
`wtf run --grafana` and open the dashboard link printed at startup. The
`$fred-start` skill uses this mode with **All Services [env prod]** by default
and opens the filtered dashboard in Codex. The migration output appears in the
logs while the status table tracks the service processes.
The dashboard still works when several checkouts run in parallel. Each
checkout's filter stays the same across runs and branch switches.

The status table uses the launched task graph. It probes the three APIs and
frontend using the local listener ports from their VS Code tasks. For workers,
**Running** means their process is alive. It does not confirm job processing.
If a heartbeat stops, Grafana shows **Offline** after 30 seconds. The
dashboard has a five-second refresh when opened using the worktree link.

Terminal output continues alongside Grafana. The runner buffers a bounded
amount of output in memory and keeps running if the collector is unavailable.
Logs that could not be delivered can be missing from Grafana. Loki retains
received logs according to the deployment factory's local retention settings.
Press **Ctrl+C** in the terminal that owns the run to stop that stack.

If you change the ports in the deployment factory, set
`FRED_WORKTREE_LOG_PORT` and `GRAFANA_PORT` in the shell that launches `wtf`
or pass `--alloy-port` and `--grafana-port`.

## Manage worktrees

- `wtf list` shows Git worktrees and their service URLs.
- `wtf create <branch>` creates and configures a worktree. Pass
  `--no-claude` to skip opening Claude or `--code` to open VS Code.
  `--from-issue <number>` derives the branch name from a GitHub issue.
- `wtf open <branch-or-path>` opens an existing linked checkout.
- `wtf remove <branch-or-path>` removes a clean linked checkout. Use its
  path for a detached checkout. `wtf clean` lists removable checkouts.
