# Copyright Thales 2026
# SPDX-License-Identifier: Apache-2.0
"""Existing chat factory, consuming only the active Weaver turn's facts."""

from __future__ import annotations

import json
import logging
import os
import re
from collections.abc import Callable, Collection
from typing import TYPE_CHECKING, Any, Protocol

from azure.identity import AzureAuthorityHosts, ClientSecretCredential
from fred_core.common import ModelConfiguration
from fred_core.model.credentials import catalogue_credential
from fred_core.model.factory import get_embeddings, get_model
from fred_core.model.openai_chat import FredChatOpenAI
from fred_sdk.contracts.context import BoundRuntimeContext
from fred_sdk.contracts.models import AgentDefinition
from fred_sdk.contracts.runtime import ChatModelFactoryPort
from fred_sdk.contracts.weaver import InferenceAdmission, ModelAuth, ModelMetadata
from langchain_core.language_models.chat_models import BaseChatModel
from pydantic import SecretStr

from fred_runtime.runtime_support.llm_diagnostics import (
    MODEL_ID_METADATA,
    MODEL_ROUTE_METADATA,
)
from fred_runtime.support.reasoning_replay import ReasoningReplay

from .contracts import (
    ModelCapability,
    ModelRoutingError,
    ModelSelection,
    ModelSelectionSource,
)
from .guard import NO_AUTH_BEARER, checked_clients, guarded_model
from .turn import InferenceAuthority, TurnAuthority, current_turn

if TYPE_CHECKING:
    from fred_sdk.contracts.weaver import InferenceCredentialBinding

logger = logging.getLogger(__name__)

_SEGMENT = re.compile(r"(?!\.{1,2}$)[A-Za-z0-9._-]+")
_ENTRA_UNAVAILABLE = {
    "en": "Inference authentication is unavailable for the approved source.",
    "fr": "L'authentification d'inférence est indisponible pour la source approuvée.",
}
_TEMPERATURE_REFUSED = {
    "en": "The model client does not accept the admitted temperature.",
    "fr": "Le client du modèle n'accepte pas la température admise.",
}


def _local_secret(variable: str | None) -> str:
    secret = os.environ.get(variable) if variable else None
    if not secret:
        raise ModelRoutingError(
            {
                "en": "Inference credential is unavailable for the approved source.",
                "fr": "L'identifiant d'inférence est indisponible pour la source approuvée.",
            }
        )
    return secret


class ModelProvider(Protocol):
    def build_model(
        self, model_config: ModelConfiguration, *, capability: ModelCapability
    ) -> object: ...


class FredCoreModelProvider:
    def build_model(
        self, model_config: ModelConfiguration, *, capability: ModelCapability
    ) -> object:
        return (
            get_embeddings(model_config)
            if capability == ModelCapability.EMBEDDING
            else get_model(model_config)
        )


class RoutedChatModelFactory(ChatModelFactoryPort):
    def __init__(
        self,
        *,
        credentials: tuple[InferenceCredentialBinding, ...] = (),
        normalize_streamed_tool_call_ids: bool = True,
        wait_for_model_capacity: bool = False,
    ) -> None:
        self._resume_at: dict[tuple[str, str], float] | None = (
            {} if wait_for_model_capacity else None
        )
        self._normalize_streamed_tool_call_ids = normalize_streamed_tool_call_ids
        self._credentials = {item.credential_binding: item for item in credentials}
        if len(self._credentials) != len(credentials):
            raise ModelRoutingError(
                {
                    "en": "Duplicate inference credential binding.",
                    "fr": "Liaison d'identifiant d'inférence en double.",
                }
            )
        self._entra: dict[tuple[str, str, str], ClientSecretCredential] = {}

    def build(
        self, definition: AgentDefinition, binding: BoundRuntimeContext
    ) -> BaseChatModel:
        return self.build_for_chat(definition=definition, binding=binding)[0]

    def build_for_chat(
        self, *, definition: AgentDefinition, binding: BoundRuntimeContext
    ) -> tuple[BaseChatModel, ModelSelection]:
        authority = current_turn()
        authority.check_context(binding.runtime_context, definition.agent_id)
        if binding.runtime_context.chat_profile_id is not None:
            raise ModelRoutingError(
                {
                    "en": "Legacy model profile requires explicit offer re-selection.",
                    "fr": "Un profil de modèle hérité exige de sélectionner à nouveau une offre.",
                }
            )
        return self.build_admitted(authority, authority.binding.inference)

    def build_for_title(self) -> BaseChatModel:
        authority = current_turn()
        title = authority.binding.title
        if title is None:
            raise ModelRoutingError(
                {
                    "en": "No title inference was admitted.",
                    "fr": "Aucune inférence de titre n'a été admise.",
                }
            )
        return self.build_admitted(authority, title.inference)[0]

    def build_admitted(
        self,
        authority: InferenceAuthority,
        admission: InferenceAdmission,
        *,
        metadata: ModelMetadata | None = None,
        observe_payload: Callable[[dict[str, Any]], None] | None = None,
    ) -> tuple[BaseChatModel, ModelSelection]:
        authority.check_admission(admission)
        selection = admission.selection
        connection = admission.connection
        model_id = selection.key.upstream_model_id
        auth = connection.auth
        local = self._credentials.get(connection.credential_binding)
        try:
            managed_key = catalogue_credential(
                admission.encrypted_credential,
                selection.key.source_id,
                connection.api_root,
            )
        except ValueError:
            raise ModelRoutingError(
                {
                    "en": "The catalogue credential does not match the admitted connection.",
                    "fr": "L'identifiant du catalogue ne correspond pas à la connexion autorisée.",
                }
            ) from None
        if managed_key is not None and (
            auth.kind != "api_key"
            or connection.route != "standard"
            or connection.api_version
            or auth.gateway_key_header
        ):
            raise ModelRoutingError(
                {
                    "en": "Unsupported catalogue authentication.",
                    "fr": "L'authentification du catalogue n'est pas prise en charge.",
                }
            )
        if managed_key is None and (local is None or not local.attests(connection)):
            raise ModelRoutingError(
                {
                    "en": "Inference source provisioning does not match the approved connection.",
                    "fr": "Le provisionnement de la source d'inférence ne correspond pas à la connexion approuvée.",
                }
            )
        # This identifier becomes a path segment on this route.
        if connection.route == "azure_deployment" and not _SEGMENT.fullmatch(model_id):
            raise ModelRoutingError(
                {
                    "en": "Invalid model identifier for a deployment route.",
                    "fr": "Identifiant de modèle invalide pour une route de déploiement.",
                }
            )
        config = ModelConfiguration(
            provider="openai",
            name=model_id,
            settings={
                **admission.chat_settings(),
                "normalize_streamed_tool_call_ids": self._normalize_streamed_tool_call_ids,
            },
        )
        identity = json.dumps(
            selection.key.identity, ensure_ascii=False, separators=(",", ":")
        )
        provenance = ModelSelection(
            source=ModelSelectionSource(selection.source),
            capability=ModelCapability.CHAT,
            profile_id=identity,
            capability_id=identity,
            model=config,
        )
        # Nested provider parameters are JSON values and cannot be hashed directly.
        cache_key = selection.model_dump_json()
        model = authority.models.get(cache_key)
        if model is None:
            gateway = (
                (auth.gateway_key_header, _local_secret(local.gateway_key_env))
                if auth.gateway_key_header and local is not None
                else None
            )
            if managed_key is not None:
                api_key, bearers = managed_key, {managed_key.get_secret_value()}
            elif local is not None:
                api_key, bearers = self._authentication(local, auth)
            else:
                raise ModelRoutingError(
                    {
                        "en": "Inference credentials are unavailable.",
                        "fr": "Les identifiants d'inférence sont indisponibles.",
                    }
                )
            if isinstance(authority, TurnAuthority):
                metadata = next(
                    (
                        offer.metadata
                        for offer in authority.binding.models.offers
                        if offer.key == selection.key
                    ),
                    None,
                )
            replay = ReasoningReplay.from_admission(admission, metadata)
            built = get_model(
                config,
                inference_api_key=api_key,
                wrap_clients=checked_clients(
                    authority,
                    admission,
                    bearers,
                    gateway,
                    self._resume_at if observe_payload is None else None,
                    observe_payload=observe_payload,
                    refresh_bearer=api_key if callable(api_key) else None,
                    replay=replay,
                ),
            )
            if type(built) is not FredChatOpenAI:
                raise TypeError("Expected the connected OpenAI-compatible client")
            # LangChain silently drops a temperature some models refuse, at construction
            # or when serializing. Every call path sends this payload. An admitted setting
            # is never ignored, and the guard would report this as lost authority.
            temperature = selection.options.temperature
            if (
                temperature is not None
                and built._get_request_payload([]).get("temperature") != temperature
            ):
                raise ModelRoutingError(_TEMPERATURE_REFUSED)
            model = guarded_model(built, authority.check, replay)
            model.metadata = {
                **(model.metadata or {}),
                MODEL_ID_METADATA: identity,
                MODEL_ROUTE_METADATA: connection.route,
            }
            authority.models[cache_key] = model
        logger.info(
            "Inference source=%s requested=%s model=%s policy_revision=%s source_revision=%s snapshot_revision=%s",
            selection.source,
            getattr(authority, "choice", None),
            selection.key,
            selection.policy_revision,
            selection.source_revision,
            selection.snapshot_revision,
        )
        return model, provenance

    def _authentication(
        self, local: InferenceCredentialBinding, auth: ModelAuth
    ) -> tuple[SecretStr | Callable[[], str], Collection[str]]:
        """What the client sends, and the bearers the guard accepts for this model."""
        if auth.kind == "none":
            return SecretStr(NO_AUTH_BEARER), {NO_AUTH_BEARER}
        if auth.kind == "api_key":
            secret = _local_secret(local.api_key_env)
            return SecretStr(secret), {secret}
        credential = self._entra_credential(local, auth)
        issued: set[str] = set()

        def token() -> str:
            # Outside the except block: the Entra error must not stay as __context__.
            try:
                value = credential.get_token(str(auth.scope)).token
            except Exception:
                value = None
            if not value:
                raise ModelRoutingError(_ENTRA_UNAVAILABLE) from None
            issued.add(value)
            return value

        return token, issued

    def _entra_credential(
        self, local: InferenceCredentialBinding, auth: ModelAuth
    ) -> ClientSecretCredential:
        tenant_id, client_id = str(auth.tenant_id), str(auth.client_id)
        key = (local.credential_binding, tenant_id, client_id)
        credential = self._entra.get(key)
        if credential is not None:
            return credential
        secret = _local_secret(local.client_secret_env)
        try:
            # Explicit authority: AZURE_AUTHORITY_HOST must not redirect the client secret.
            # No retry, so that the two timeouts really bound the token request.
            credential = ClientSecretCredential(
                tenant_id=tenant_id,
                client_id=client_id,
                client_secret=secret,
                authority=AzureAuthorityHosts.AZURE_PUBLIC_CLOUD,
                connection_timeout=5,
                read_timeout=15,
                retry_total=0,
            )
        except Exception:
            credential = None
        if credential is None:
            raise ModelRoutingError(_ENTRA_UNAVAILABLE) from None
        self._entra[key] = credential
        return credential
