"""Select revisions only when Fred explicitly identifies a versioned workbook."""

import json
from pathlib import Path


def final_files(outputs: Path, suffix: str) -> list[Path]:
    manifest = outputs / "artifacts.json"
    identities = json.loads(manifest.read_text()) if manifest.is_file() else {}
    files = []
    versions = {}
    for path in sorted(outputs.rglob("*")):
        if not path.is_file() or path.suffix.lower() != suffix:
            continue
        info = identities.get(str(path.relative_to(outputs)), {})
        workbook, version = info.get("workbook_id"), info.get("version")
        if (
            suffix == ".xlsx"
            and isinstance(workbook, str)
            and workbook
            and type(version) is int
            and version > 0
        ):
            versions.setdefault(workbook, {}).setdefault(version, []).append(path)
        else:
            files.append(path)
    # Two files advertised as the same latest version still need human review.
    for revisions in versions.values():
        files.extend(revisions[max(revisions)])
    return files
