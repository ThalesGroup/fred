# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
# /// script
# dependencies = ["python-dotenv>=1.0"]
# ///
"""Initialize the MCP OAuth encryption key for local Fred Agents."""

import fcntl
from base64 import urlsafe_b64encode
from pathlib import Path
from secrets import token_bytes
from shutil import copyfile
from tempfile import TemporaryDirectory

from dotenv import dotenv_values, set_key

KEY_NAME = "FRED_MCP_OAUTH_ENCRYPTION_KEY"
FRED_AGENTS = Path(__file__).resolve().parents[1] / "apps/fred-agents"


def setup_dev_key(app_dir: Path) -> bool:
    """Set a missing key in the checkout's local .env and report whether it was written."""
    env_file = app_dir / "config/.env"
    if not env_file.exists():
        raise SystemExit(f"{env_file} does not exist.")

    lock_file = app_dir / "target/.mcp-oauth-key.lock"
    lock_file.parent.mkdir(exist_ok=True)
    with lock_file.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if dotenv_values(env_file, interpolate=False).get(KEY_NAME):
            return False
        if env_file.is_symlink():
            raise SystemExit(f"Set {KEY_NAME} in the file linked by {env_file}.")

        key = urlsafe_b64encode(token_bytes(32)).decode("ascii")
        # Keep staged secrets in ignored build output if the process is interrupted.
        with TemporaryDirectory(dir=lock_file.parent) as scratch:
            prepared = Path(scratch) / env_file.name
            copyfile(env_file, prepared)
            set_key(prepared, KEY_NAME, key)
            prepared.chmod(0o600)
            prepared.replace(env_file)
        return True


if __name__ == "__main__":
    status = "initialized" if setup_dev_key(FRED_AGENTS) else "already configured"
    print(f"MCP OAuth development key {status} in apps/fred-agents/config/.env.")
