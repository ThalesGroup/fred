# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0

import re
from urllib.parse import unquote, urlsplit

OFFICE_DOWNLOAD_ROUTE = "/fs/download/"
OFFICE_SESSION_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._:@+-]*$"
_VERSIONED = re.compile(
    r"(?:outputs/[^/]+/office-versions/[0-9a-f]{64}/[^/]+\.(?:pptx|pdf|xlsx|preview\.json)"
    r"|spreadsheets/[^/]+/[^/]+-[0-9a-f]{8}\.(?:xlsx|preview\.json))",
    re.IGNORECASE,
)


def office_workspace_path(
    href: str, user_id: str, team_id: str, instance_id: str
) -> str | None:
    try:
        url = urlsplit(href)
    except ValueError:
        return None
    path = unquote(url.path)
    root = f"teams/{team_id}/agents/{instance_id}/users/{user_id}/"
    _, route, workspace_path = path.partition(OFFICE_DOWNLOAD_ROUTE)
    if (
        url.scheme
        or url.netloc
        or url.query
        or url.fragment
        or not route
        or not workspace_path.startswith(root)
        or "\\" in path
        or any(ord(char) < 32 for char in path)
        or any(segment in {".", ".."} for segment in path.split("/"))
        or not _VERSIONED.fullmatch(workspace_path.removeprefix(root))
    ):
        return None
    return workspace_path
