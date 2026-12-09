"""Read saved chat evidence without repeating inference or tool execution."""

import json
import subprocess
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

from .download import digest, verified_reference


def expected_output(case):
    meta = case.get("metadata", {})
    try:
        if "rubric" in meta:
            return {"rubric": verified_reference(case, "rubric").read_text()}
        if "golden" in meta:
            from .benchmarks.spreadsheetbench import target_values

            values = target_values(verified_reference(case, "golden"), meta, True)
            return dict(
                sheet=meta["sheet"],
                cells=meta["cells"],
                values=json.loads(json.dumps(values, default=str)),
            )
        if "size" in meta:
            from .benchmarks.batch import VERSION, requirement

            if case["provenance"].get("version") == VERSION:
                return {
                    f"R{i:04d}": requirement(i)[1] for i in range(1, meta["size"] + 1)
                }
        return meta or None
    except Exception as exc:
        return {"reference_error": str(exc)}


def document_text(path):
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        return subprocess.check_output(
            ["pdftotext", "-layout", str(path), "-"], timeout=60
        ).decode()
    if suffix in (".xlsx", ".docx", ".pptx"):
        with ZipFile(path) as archive:
            if sum(i.file_size for i in archive.infolist()) > 64 * 1024**2:
                raise ValueError("Oversized Office package")
            if suffix == ".xlsx":
                from .benchmarks.gdpval.judge_evidence import cells

                return cells(path)["text"]
            names = (
                ["word/document.xml"]
                if suffix == ".docx"
                else sorted(
                    n
                    for n in archive.namelist()
                    if n.startswith("ppt/slides/slide") and n.endswith(".xml")
                )
            )
            return "\n".join(
                node.text
                for name in names
                for node in ElementTree.fromstring(archive.read(name)).iter()
                if node.tag.endswith("}t") and node.text
            )
    return path.read_text()


def documents(client, case, folder, row):
    files = [("input", Path(p)) for p in case.get("inputs", [])]
    files.extend(("output", folder / "outputs" / p) for p in row.get("artifacts", []))
    for role, path in files:
        name = f"{role} document: {path.name}"
        try:
            if role == "input" and digest(path) != case["files"][path.name]:
                raise ValueError("Input changed since the saved run")
            text = document_text(path)
        except Exception as exc:
            with client.start_as_current_observation(
                name=name, level="WARNING", status_message=str(exc)
            ):
                pass
            continue
        # Keep each observation below the SDK's attribute size limit.
        for offset in range(0, max(1, len(text)), 32000):
            with client.start_as_current_observation(
                name=name,
                metadata={"offset": offset},
                output=text[offset : offset + 32000],
            ):
                pass


def stream_evidence(client, folder, output):
    """Preserve partial turns too. Recorded events have no reliable wall clock."""
    answer = folder / "answer.md"
    if answer.exists():
        output["answer"] = answer.read_text()
    events = folder / "events.jsonl"
    if not events.exists():
        return
    pending = {}
    chunks = []
    with events.open() as lines:
        for line in lines:
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                output["incomplete_stream"] = True
                continue
            kind = event["kind"]
            if kind == "tool_call":
                pending[event["call_id"]] = event
            elif kind == "tool_result":
                call = pending.pop(event["call_id"], {})
                with client.start_as_current_observation(
                    name="Recorded tool: "
                    + (event.get("tool_name") or call.get("tool_name") or "unknown"),
                    input=call.get("arguments"),
                    output=event,
                    level="ERROR" if event.get("is_error") else "DEFAULT",
                ):
                    pass
            elif kind in (
                "execution_error",
                "node_error",
                "error",
                "execution_interrupted",
                "awaiting_human",
            ):
                output.setdefault("events", []).append(event)
            elif kind == "assistant_delta":
                chunks.append(event.get("delta") or "")
            elif kind == "final":
                output.setdefault("answer", event.get("content"))
                for key in ("sources", "ui_parts"):
                    if event.get(key):
                        output[key] = event[key]
    if chunks and not output.get("answer"):
        output["partial_answer"] = "".join(chunks)
    if pending:
        output["unfinished_tools"] = list(pending.values())
