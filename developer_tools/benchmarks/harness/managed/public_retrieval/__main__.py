import argparse
import json
from pathlib import Path

from . import SELECTION, __doc__ as description, indexes, prepare


def main():
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--root", type=Path, default=Path("runs/data"))
    parser.add_argument("--selection", type=Path, default=SELECTION)
    parser.add_argument("--catalog", action="store_true")
    args = parser.parse_args()
    if args.catalog:
        questions, finance = indexes(args.root / "retrieval/cache")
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
