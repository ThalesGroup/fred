# Copyright Thales 2026
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import ssl

import pytest
from fred_core.tasks.models import IngestionProcessingProfile
from pydantic import ValidationError

from knowledge_flow_backend.common.remote_extraction import RemoteExtractionConfig, RemoteExtractorConfig, extraction_ssl_context, routed_extraction_profile


def test_routes_only_configured_profile(app_context):
    settings = app_context.get_config()
    assert routed_extraction_profile(settings, "rich") is None
    settings.remote_extraction = RemoteExtractionConfig.model_validate(
        {"callback_url": "https://fred.example/knowledge-flow/v1", "profiles": {"rich": {"url": "https://gpu.example", "token_env": "RICH_WORKER_TOKEN"}}}
    )
    assert str(settings.remote_extraction.profiles["rich"].url) == "https://gpu.example/"
    assert routed_extraction_profile(settings, "rich") == "rich"
    assert routed_extraction_profile(settings, "fast") is None
    assert routed_extraction_profile(settings, None) is None
    settings.processing.default_profile = IngestionProcessingProfile.rich
    assert routed_extraction_profile(settings, None) == "rich"


@pytest.mark.parametrize(
    ("name", "url"),
    [("common", "https://gpu.example"), ("rich", "http://gpu.example"), ("rich", "https://u@gpu.example"), ("rich", "https://gpu.example?a=1")],
)
def test_rejects_unsupported_routing(name, url):
    with pytest.raises(ValidationError):
        RemoteExtractionConfig.model_validate({"callback_url": "https://fred.example/knowledge-flow/v1", "profiles": {name: {"url": url, "token_env": "WORKER_TOKEN"}}})


def test_plain_http_requires_an_opt_in_on_the_worker():
    payload = {"callback_url": "http://fred.example/knowledge-flow/v1", "profiles": ["fast"], "token_env": "WORKER_TOKEN"}
    with pytest.raises(ValidationError):
        RemoteExtractorConfig.model_validate(payload)
    assert RemoteExtractorConfig.model_validate({**payload, "allow_http": True}).allow_http


def test_system_tls_context_verifies_certificates_and_hostnames():
    context = extraction_ssl_context(None)
    assert context.verify_mode == ssl.CERT_REQUIRED
    assert context.check_hostname
