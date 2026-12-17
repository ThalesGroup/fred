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

import os
import ssl
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Self

from fred_core.tasks.models import IngestionProcessingProfile
from pydantic import AnyHttpUrl, BaseModel, ConfigDict, Field, model_validator

from knowledge_flow_backend.common.processing_profile_context import coerce_processing_profile

if TYPE_CHECKING:
    from knowledge_flow_backend.common.structures import Configuration

EnvName = Annotated[str, Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")]


class ExtractionEndpoint(BaseModel):
    """Address and credentials of a worker selected by the base poller."""

    model_config = ConfigDict(extra="forbid")

    url: AnyHttpUrl
    token_env: EnvName
    ca_file: Path | None = None


class ExtractionLimits(BaseModel):
    """Maximum bytes and files accepted by either side of the transfer."""

    model_config = ConfigDict(extra="forbid")

    max_input_bytes: int = Field(default=100 * 1024**2, gt=0)
    max_result_bytes: int = Field(default=512 * 1024**2, gt=0)
    max_artifacts: int = Field(default=2048, gt=0, le=2048)


class RemoteExtractionConfig(ExtractionLimits):
    """Routes configured at the base installation."""

    profiles: dict[IngestionProcessingProfile, ExtractionEndpoint] = Field(min_length=1)
    callback_url: AnyHttpUrl
    allow_http: bool = False

    @model_validator(mode="after")
    def validate_transport(self) -> Self:
        """Validate both legs before routing any extraction remotely."""
        for endpoint in self.profiles.values():
            validate_url(endpoint.url, self.allow_http)
        validate_url(self.callback_url, self.allow_http)
        return self


class RemoteExtractorConfig(ExtractionLimits):
    """Standalone worker settings, including the single trusted callback origin."""

    profiles: set[IngestionProcessingProfile] = Field(min_length=1)
    token_env: EnvName
    callback_url: AnyHttpUrl
    callback_ca_file: Path | None = None
    allow_http: bool = False
    concurrency: int = Field(default=1, gt=0)
    max_workspace_bytes: int = Field(default=2 * 1024**3, gt=0)
    require_cuda: bool = False

    @model_validator(mode="after")
    def validate_transport(self) -> Self:
        """Require an explicit opt-in for cleartext callback traffic."""
        validate_url(self.callback_url, self.allow_http)
        if self.max_workspace_bytes < self.max_input_bytes:
            raise ValueError("max_workspace_bytes must cover max_input_bytes")
        return self


def validate_url(url: AnyHttpUrl, allow_http: bool) -> None:
    """Accept an operator-supplied service root without inline credentials."""
    if url.username or url.password or url.query is not None or url.fragment is not None:
        raise ValueError("Extraction service URLs cannot include credentials, a query or a fragment")
    if url.scheme != "https" and not allow_http:
        raise ValueError("Extraction service URLs require HTTPS unless allow_http is enabled")


def routed_extraction_profile(configuration: "Configuration", profile: IngestionProcessingProfile | str | None) -> IngestionProcessingProfile | None:
    """Use the same effective profile for dispatch and publication."""
    routes = configuration.remote_extraction
    if routes is None:
        return None
    selected = coerce_processing_profile(profile) or configuration.processing.default_profile
    return selected if selected in routes.profiles else None


def extraction_ssl_context(ca_file: Path | None) -> ssl.SSLContext:
    """Use system trust and optionally add the deployment's private CA."""
    context = ssl.create_default_context()
    if ca_file is not None:
        context.load_verify_locations(cafile=str(ca_file))
    return context


def extraction_token(env_name: str) -> str:
    """Load an HTTP bearer value without including it in configuration or errors."""
    value = os.getenv(env_name, "")
    if not value or not value.isascii() or any(not 33 <= ord(char) <= 126 for char in value):
        raise ValueError(f"{env_name} must contain a nonempty ASCII extraction token without whitespace")
    return value
