"""Combined public dataset import CLI. See managed/benchmarks for individual implementations."""

import argparse
import json
from pathlib import Path

from .benchmarks import gdpval, spreadsheetbench
from .download import read_selection


def prepare(root, selection=None):
    choices = read_selection(selection) if selection else None
    return spreadsheetbench.prepare(root, selection=choices) + gdpval.prepare(
        root, selection=choices
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("runs/data"))
    parser.add_argument("--selection", type=Path, default=None)
    parser.add_argument("--catalog", action="store_true")
    args = parser.parse_args()
    if args.catalog:
        root = args.root.resolve() / "office"
        _, sheets = spreadsheetbench.indexes(root)
        gdp = gdpval.index(root)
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
