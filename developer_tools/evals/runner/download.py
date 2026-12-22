"""Cache public benchmark files locally, optionally checking a pinned SHA-256."""

import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory

import requests
import yaml


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def download(url: str, target: Path, expected: str | None = None) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        with TemporaryDirectory(dir=target.parent) as folder:
            tmp = Path(folder) / "download"
            with requests.get(url, stream=True, timeout=(10, 90)) as response:
                response.raise_for_status()
                with tmp.open("wb") as stream:
                    for chunk in response.iter_content(1024 * 1024):
                        stream.write(chunk)
            if expected and digest(tmp) != expected:
                raise ValueError(f"Checksum mismatch for download of {target}")
            tmp.replace(target)
    elif expected and digest(target) != expected:
        raise ValueError(f"Checksum mismatch. Remove {target} and retry.")
    return target


def verified_reference(case, field):
    path = Path(case["metadata"][field])
    if digest(path) != case["provenance"][field + "_sha256"]:
        raise ValueError("Changed reference file for " + case["id"])
    return path


def read_selection(path: Path) -> dict:
    choices = yaml.safe_load(path.read_text())
    if not isinstance(choices, dict):
        raise ValueError(f"Expected a benchmark selection mapping in {path}")
    return choices
