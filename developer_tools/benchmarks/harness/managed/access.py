"""Local Fred login and Simple agent form settings for isolated evaluations."""

import contextlib
import os
import sys

import httpx
from fred_core.cli.auth import (
    KeycloakLoginConfig,
    KeycloakUserSessionManager,
    default_keycloak_token_file,
)

CONTROL = "http://localhost:8222/control-plane/v1"
KNOWLEDGE = "http://localhost:8111/knowledge-flow/v1"


def pod_url(settings):
    return f"http://localhost:{int(settings.get('FRED_EVAL_POD_PORT', '8000'))}/fred/agents/v2"


POD = pod_url(os.environ)
READ = [
    "document_access",
    "mcp-knowledge-flow-mcp-tabular",
    "document_summarize",
    "document_verbatim",
    "document_extract",
    "document_similarity",
]
WRITE = {".xlsx": "spreadsheet", ".pptx": "ppt_builder", ".docx": "word_template"}
TEMPLATES = {
    "react": "fred-agents:fred.github.assistant",
    "deep": "fred-agents:fred.github.deep_assistant",
}


class Login(httpx.Auth):
    def __init__(self, pod=POD):
        self.pod = pod
        self.session = KeycloakUserSessionManager(
            config=KeycloakLoginConfig(
                realm_url="http://localhost:8080/realms/app", client_id="app"
            ),
            cache_file=default_keycloak_token_file(),
            log_prefix="[eval]",
        )

    def token(self):
        with contextlib.redirect_stdout(sys.stderr):
            token = self.session.get_access_token()
        if not token:
            raise RuntimeError("Sign in using fred-agents-cli --login")
        return token

    def auth_flow(self, request):
        if not any(
            str(request.url).startswith(url + "/")
            for url in (CONTROL, KNOWLEDGE, self.pod)
        ):
            raise ValueError("Unexpected service URL")
        request.headers["Authorization"] = "Bearer " + self.token()
        yield request


def instance(agent, pack):
    extra = (
        list(WRITE.values()) if pack == "all" else ([] if pack == "read" else [pack])
    )
    if pack == "contractnli":
        extra = ["writable_document", "open_writable_document"]
    elif not set(extra) <= set(WRITE.values()):
        raise ValueError(pack)
    return dict(
        template_id=TEMPLATES[agent],
        display_name=f"Evaluation {agent} {pack}",
        usage_statement="Developers compare managed agents on public or generated documents. Outputs are offline test results only. Errors may affect evaluation scores.",
        capability_ids=READ + extra,
        capability_config_values={
            "document_access": {"attachments": True, "team_documents": True}
        },
    )


def verify_corpus(client, team, library):
    """Hybrid attachment turns can see every team library. Reject unrelated material."""
    tags = (
        client.get(
            f"{KNOWLEDGE}/tags",
            params=dict(type="document", owner_filter="team", team_id=team, limit=2),
        )
        .raise_for_status()
        .json()
    )
    ids = library["ids"] if library else []
    if sorted(t["id"] for t in tags) != sorted(ids) or (
        library and (library["team"] != team or len(ids) != 1)
    ):
        raise ValueError("Use an isolated team containing only the evaluation library")
    if not library:
        return []
    documents = []
    while True:
        page = (
            client.post(
                f"{KNOWLEDGE}/documents/metadata/browse",
                json=dict(tag_id=ids[0], offset=len(documents), limit=100),
            )
            .raise_for_status()
            .json()
        )
        if page["total"] != len(library["files"]) or not page["documents"]:
            raise ValueError("Live library size differs from the evaluation manifest")
        documents.extend(page["documents"])
        if len(documents) >= page["total"]:
            break
    hashes = {d["identity"]["document_name"]: d["file"]["sha256"] for d in documents}
    if hashes != library["files"] or any(
        d["processing"]["stages"].get("vector") != "done" for d in documents
    ):
        raise ValueError(
            "Live library content or indexing differs from the evaluation manifest"
        )
    return [d["identity"] for d in documents]
