"""Build the offline reports from the evals directory."""

from contextlib import chdir

from .explorer import build_reports

if __name__ == "__main__":
    with chdir("runs"):
        build_reports()
