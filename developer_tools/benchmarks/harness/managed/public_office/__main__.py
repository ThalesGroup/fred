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
        _, sheets, gdp = indexes(args.root.resolve() / "office")
        for key, row in sheets.items():
            print(
                json.dumps(
                    dict(
                        benchmark="spreadsheetbench",
                        id=key,
                        instruction=row["instruction"],
                        target=row["answer_position"],
                    )
                )
            )
        for key, row in gdp.items():
            print(
                json.dumps(
                    dict(
                        benchmark="gdpval",
                        id=key,
                        prompt=row["prompt"],
                        references=row["reference_files"],
                        outputs=row["deliverable_files"],
                    )
                )
            )
    else:
        print(json.dumps(prepare(args.root, args.selection), indent=2))


if __name__ == "__main__":
    main()
