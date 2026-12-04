"""Inspect the platform Word default, or install the sample in an empty local slot. Use exclusive admin access during setup."""

import argparse
import json
from contextlib import closing
from pathlib import Path

import httpx

from .access import CONTROL, Login
from .download import digest

URL = f"{CONTROL}/platform/capability-preparations/fred-agents/word_template/word_template_library"
SAMPLE = Path(__file__).with_name("General business document.docx")


def selection(client):
    return client.get(URL).raise_for_status().json()


def install(client):
    current = selection(client)
    if current.get("active") or current.get("candidate"):
        raise ValueError(
            "The platform already has an active or pending Word library. Nothing changed."
        )
    config = dict(preparation_hashes=[digest(SAMPLE)], template_labels=[SAMPLE.stem])
    with SAMPLE.open("rb") as stream:
        return (
            client.put(
                URL + "/candidate",
                files={
                    "file": (
                        SAMPLE.name,
                        stream,
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    )
                },
                data=dict(
                    config_json=json.dumps(config),
                    retained_asset_ids_json="[]",
                    expected_active_preparation_id="",
                ),
            )
            .raise_for_status()
            .json()
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--install-platform-default",
        action="store_true",
        help="Change the shared Word default for this local deployment",
    )
    args = parser.parse_args()
    auth = Login()
    with (
        closing(auth.session),
        httpx.Client(auth=auth, timeout=120, trust_env=False) as client,
    ):
        print(
            json.dumps(
                install(client) if args.install_platform_default else selection(client)
            )
        )
