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
  which starts the three APIs, three workers and frontend. Use
  `wtf run 'All Services [env server]'` for the server profile.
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

The service tasks expect the local infrastructure and database schemas to be
available, as they do in VS Code. Only service listener ports and local URLs
are isolated. Copied environment files can still point to the same database,
Temporal namespace and task queues. Use separate infrastructure or worktree
profiles when testing worker behavior that requires data or queue isolation.
See the [local testing guide](../../docs/swift/TESTING.md).

## Use from Codex desktop

Select **Worktree** and the **Fred** local environment when starting a chat.
Its setup runs `wtf setup`. Use the **Run Fred services** toolbar action to
start the default VS Code task in that chat's terminal. When reviewing an older
branch, the environment can use the updated CLI from the main checkout and
read the reviewed branch's task definitions. If you attach a
worktree that Git created separately, run `wtf setup` from its terminal once.

## Manage worktrees

- `wtf list` shows Git worktrees and their service URLs.
- `wtf create <branch>` creates and configures a worktree. Pass
  `--no-claude` to skip opening Claude or `--code` to open VS Code.
  `--from-issue <number>` derives the branch name from a GitHub issue.
- `wtf open <branch-or-path>` opens an existing linked checkout.
- `wtf remove <branch-or-path>` removes a clean linked checkout. Use its
  path for a detached checkout. `wtf clean` lists removable checkouts.
