"""Serialize root Makefile database upgrades for the current developer."""

import fcntl
import os
import sys
from pathlib import Path


def main() -> None:
    """Hold the lock until the recursive make and its migrations exit."""
    command = sys.argv[1:]
    # GNU make still runs recursive recipes with -n, -q or -t.
    short_flags = os.environ.get("MAKEFLAGS", "").partition(" ")[0]
    if not short_flags.startswith("-") and any(flag in short_flags for flag in "nqt"):
        os.execvp(command[0], command)

    lock_path = Path.home() / ".fred" / "dev-db-upgrade.lock"
    lock_path.parent.mkdir(exist_ok=True)
    with lock_path.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Waiting for another Fred development migration to finish.", flush=True)
            fcntl.flock(lock, fcntl.LOCK_EX)
        os.set_inheritable(lock.fileno(), True)
        os.execvp(command[0], command)


if __name__ == "__main__":
    main()
