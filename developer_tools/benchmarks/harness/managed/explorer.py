"""Build the offline reports from the harness directory."""

from contextlib import chdir
from .dashboard.explorer import build_reports

if __name__ == "__main__":
    with chdir("runs"):
        build_reports()
