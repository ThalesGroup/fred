"""Identify the latest native -vN revision without guessing between deliverables."""

from pathlib import Path
import re


def final_files(outputs: Path, suffix: str) -> list[Path]:
    latest = {}
    for path in outputs.rglob("*"):
        if not path.is_file() or path.suffix.lower() != suffix:
            continue
        match = re.fullmatch(r"(.+)-v([1-9][0-9]*)", path.stem)
        stem, version = (
            (match[1], int(match[2]))
            if match and int(match[2]) >= 2
            else (path.stem, 1)
        )
        key = (path.parent, stem)
        if key not in latest or latest[key][0] < version:
            latest[key] = (version, path)
    return [path for _, path in latest.values()]
