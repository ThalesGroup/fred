"""Combined public dataset import CLI. See benchmarks for individual implementations."""

import argparse
import json
from pathlib import Path

from benchmarks import finqa, qasper

from .catalog import shared_inputs
from .contracts import Config
from .download import read_selection


def prepare(root, selection=None):
    config = Config(root, selection=read_selection(selection) if selection else None)
    return shared_inputs(qasper.prepare(config) + finqa.prepare(config))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("runs/data"))
    parser.add_argument("--selection", type=Path, default=None)
    parser.add_argument("--catalog", action="store_true")
    args = parser.parse_args()
    if args.catalog:
        root = args.root / "retrieval/cache"
        questions = qasper.indexes(root)
        finance = finqa.indexes(root)
        for key, (paper, q) in questions.items():
            print(
                json.dumps(
                    dict(
                        benchmark="qasper", id=key, paper=paper, question=q["question"]
                    )
                )
            )
        for key, row in finance.items():
            print(
                json.dumps(
                    dict(benchmark="finqa", id=key, question=row["qa"]["question"])
                )
            )
    else:
        print(json.dumps(prepare(args.root, args.selection), indent=2))


if __name__ == "__main__":
    main()
