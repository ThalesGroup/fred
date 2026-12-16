# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from knowledge_flow_worker.features.manager_processing.contracts import Descriptor, Work
from tests.model_admissions import indexing_models


@pytest.fixture
def descriptor():
    organization = uuid4()
    return Descriptor(
        work=Work(contract_version=1, installation_id=uuid4(), processing_id=uuid4(), document_id=uuid4(), organization_id=organization, original_sha256="a" * 64, profile="fast"),
        organization_id=organization,
        space_id=uuid4(),
        folder_id=uuid4(),
        folder_path="/folder",
        session_id=None,
        name="test.txt",
        mime="text/plain",
        size=10,
        actor="writer",
        stage="indexing",
        generation=uuid4(),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
        output_prefix="document/output/generation/",
        max_output_bytes=100000,
        max_artifacts=100,
        max_chunks=100,
        file={},
        profile_settings={},
        predecessor=None,
        committed=None,
        models=indexing_models(),
    )
