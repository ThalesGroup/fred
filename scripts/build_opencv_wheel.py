#!/usr/bin/env python3
# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Build the locked OCR wheels without OpenCV's embedded FFmpeg copies."""

import os
import subprocess
import sys
import tarfile
import tempfile
import tomllib
import zipfile
from pathlib import Path

from build_pyav_wheel import download

OPENCV_PYTHON_COMMIT = "4ddfc013fd1f13d9b9e379dbebf2cdbeb052e7f8"
FFMPEG_LIBRARIES = (
    "libavcodec",
    "libavdevice",
    "libavfilter",
    "libavformat",
    "libavutil",
    "libswresample",
    "libswscale",
)


def build_wheel(name: str, lockfile: Path, output_dir: Path) -> None:
    with lockfile.open("rb") as file:
        package = next(
            package
            for package in tomllib.load(file)["package"]
            if package["name"] == name
        )
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        if name == "opencv-python":
            # PyPI only publishes binaries for the locked version.
            if package["version"] != "4.13.0.92":
                raise ValueError(f"No source pin for {name} {package['version']}")
            project = work / name
            subprocess.run(
                [
                    "git",
                    "clone",
                    "--depth=1",
                    "--branch=92",
                    "https://github.com/opencv/opencv-python.git",
                    str(project),
                ],
                check=True,
            )
            revision = subprocess.check_output(
                ["git", "rev-parse", "HEAD"], cwd=project, text=True
            ).strip()
            if revision != OPENCV_PYTHON_COMMIT:
                raise ValueError(f"Unexpected OpenCV source revision {revision}")
            subprocess.run(
                ["git", "submodule", "update", "--init", "--depth=1", "opencv"],
                cwd=project,
                check=True,
            )
        else:
            source = package["sdist"]
            archive = work / source["url"].rsplit("/", 1)[-1]
            download(source["url"], source["hash"].removeprefix("sha256:"), archive)
            with tarfile.open(archive, "r:gz") as tar:
                tar.extractall(work / "source", filter="data")
            project = next((work / "source").iterdir())
            # The contrib sdist predates Python 3.12's distutils removal.
            build_config = project / "pyproject.toml"
            recipe = build_config.read_text()
            old_pin = '"setuptools==59.2.0"'
            if recipe.count(old_pin) != 1:
                raise ValueError(f"Unexpected setuptools pin in {name}")
            build_config.write_text(recipe.replace(old_pin, '"setuptools==69.5.1"'))

        # These OpenCV recipes use the scikit-build 0.18 API.
        constraints = work / "build-constraints.txt"
        constraints.write_text(
            "cmake==3.31.10\nnumpy==2.0.2\nscikit-build==0.18.1\nsetuptools==69.5.1\n"
        )
        env = dict(
            os.environ,
            CMAKE_ARGS=(
                "-DWITH_FFMPEG=OFF -DWITH_GSTREAMER=OFF -DWITH_QT=OFF -DWITH_GTK=OFF "
                "-DBUILD_TESTS=OFF -DBUILD_PERF_TESTS=OFF -DBUILD_EXAMPLES=OFF"
            ),
            CMAKE_BUILD_PARALLEL_LEVEL="4",
            ENABLE_CONTRIB="1" if name == "opencv-contrib-python" else "0",
        )
        subprocess.run(
            [
                "uv",
                "build",
                "--python",
                sys.executable,
                "--wheel",
                "--build-constraints",
                str(constraints),
                "--out-dir",
                str(output_dir),
                str(project),
            ],
            check=True,
            env=env,
        )
        prefix = f"{name.replace('-', '_')}-{package['version']}-"
        wheel = next(output_dir.glob(f"{prefix}*.whl"))
        with zipfile.ZipFile(wheel) as installed:
            if any(
                Path(entry).name.startswith(FFMPEG_LIBRARIES)
                for entry in installed.namelist()
            ):
                raise ValueError(f"{wheel.name} still includes FFmpeg libraries")


if __name__ == "__main__":
    build_wheel(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
