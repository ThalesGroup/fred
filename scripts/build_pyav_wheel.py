#!/usr/bin/env python3
# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

"""Build the locked PyAV wheel against the patched FFmpeg distribution."""

import hashlib
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from pathlib import Path
from urllib.request import urlopen

FFMPEG_RELEASE = "9.1-2"
FFMPEG_SHA256 = {
    "aarch64": "c8d50da3742f2800cb8a742bf407bfa975255cf4103a3d5819eadeab1d67258d",
    "x86_64": "3cb034b43eb29d55b2dc6573ddc60e7dfacf5b4b66be7fccb0cbd003dd142d79",
}


def download(url: str, expected_hash: str, destination: Path) -> None:
    with urlopen(url, timeout=120) as response, destination.open("wb") as file:
        shutil.copyfileobj(response, file)
    with destination.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != expected_hash:
            raise ValueError(f"SHA256 mismatch for {url}")


def build_wheel(lockfile: Path, output_dir: Path) -> None:
    with lockfile.open("rb") as file:
        source = next(
            package["sdist"]
            for package in tomllib.load(file)["package"]
            if package["name"] == "av"
        )
    arch = platform.machine()
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        native = work / "ffmpeg"
        archive = work / "ffmpeg.tar.gz"
        download(
            f"https://github.com/PyAV-Org/pyav-ffmpeg/releases/download/{FFMPEG_RELEASE}/ffmpeg-manylinux-{arch}.tar.gz",
            FFMPEG_SHA256[arch],
            archive,
        )
        with tarfile.open(archive, "r:gz") as tar:
            tar.extractall(native, filter="data")

        pkgconfig = native / "lib" / "pkgconfig"
        for metadata in pkgconfig.glob("*.pc"):
            metadata.write_text(
                metadata.read_text().replace("/tmp/vendor", str(native))
            )

        sdist = work / source["url"].rsplit("/", 1)[-1]
        download(source["url"], source["hash"].removeprefix("sha256:"), sdist)
        with tarfile.open(sdist, "r:gz") as tar:
            tar.extractall(work / "source", filter="data")
        project = next((work / "source").iterdir())
        # Backport PyAV's FFmpeg 9.1 header support while retaining the transcription API.
        patch = Path(__file__).with_name("pyav-ffmpeg-9.1.patch")
        subprocess.run(
            ["patch", "--batch", "-p1", "-i", str(patch.resolve())],
            cwd=project,
            check=True,
        )

        wheels = work / "wheels"
        env = dict(
            os.environ,
            PKG_CONFIG_PATH=str(pkgconfig),
            LD_LIBRARY_PATH=str(native / "lib"),
        )
        subprocess.run(
            [
                "uv",
                "build",
                "--python",
                sys.executable,
                "--wheel",
                "--out-dir",
                str(wheels),
                str(project),
            ],
            check=True,
            env=env,
        )
        subprocess.run(
            [
                "uv",
                "tool",
                "run",
                "--from",
                "auditwheel==6.8.2",
                "--python",
                sys.executable,
                "auditwheel",
                "repair",
                "--plat",
                f"manylinux_2_39_{arch}",
                "--wheel-dir",
                str(output_dir),
                str(next(wheels.glob("av-*.whl"))),
            ],
            check=True,
            env=env,
        )


if __name__ == "__main__":
    build_wheel(*map(Path, sys.argv[1:]))
