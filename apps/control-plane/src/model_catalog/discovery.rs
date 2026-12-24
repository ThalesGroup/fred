// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

use std::{collections::HashSet, sync::OnceLock, time::Duration};

use reqwest::{StatusCode, header};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::config::{
    DeclaredModel, DiscoveryAuthentication, ModelSource, Qualification, SourceInventory,
    bounded_text, public_reference_url,
};
use fred_rust_sdk::inference::ModelWire;

const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_BYTES: usize = 1024 * 1024;
pub(super) const REASONING_WRITE_TRANSPORTS: &[&str] = &[
    "responses",
    "reasoning",
    "reasoning_content",
    "content_blocks",
];
pub(super) const REASONING_REPLAYS: &[&str] = &[
    "server_reference",
    "opaque_items",
    "assistant_message",
    "none",
];

pub(super) fn valid_reasoning_read_transport(value: &str) -> bool {
    value == "text_tags" || REASONING_WRITE_TRANSPORTS.contains(&value)
}

/// Closed error vocabulary: never contains provider bodies, URLs, headers or secrets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum DiscoveryFailure {
    #[error("transport_unavailable")]
    TransportUnavailable,
    #[error("http_unavailable")]
    HttpUnavailable,
    #[error("credential_unavailable")]
    CredentialUnavailable,
    #[error("credential_rejected")]
    CredentialRejected,
    #[error("redirect_refused")]
    RedirectRefused,
    #[error("invalid_response")]
    InvalidResponse,
    #[error("response_too_large")]
    TooLarge,
    #[error("incomplete_inventory")]
    Incomplete,
}

impl DiscoveryFailure {
    pub(super) fn state(self) -> &'static str {
        match self {
            Self::TransportUnavailable
            | Self::HttpUnavailable
            | Self::CredentialUnavailable
            | Self::CredentialRejected => "unavailable",
            Self::RedirectRefused | Self::InvalidResponse | Self::TooLarge => "invalid",
            Self::Incomplete => "incomplete",
        }
    }

    /// Platform-operator diagnosis: the source, its configured endpoint and credential
    /// variable, never a secret or provider body. Not for organization administrators.
    pub fn explain(self, source: &ModelSource) -> String {
        let (url, variable) = match &source.inventory {
            SourceInventory::Discovered {
                url,
                authentication,
                ..
            } => (
                url.as_str(),
                match authentication {
                    DiscoveryAuthentication::Bearer { secret_env_var, .. } => {
                        secret_env_var.as_str()
                    }
                    DiscoveryAuthentication::Public | DiscoveryAuthentication::Managed => {
                        "its credential store"
                    }
                },
            ),
            SourceInventory::Declared { .. } => {
                ("the declared inventory", "its credential variable")
            }
        };
        let why = match self {
            Self::CredentialUnavailable => format!(
                "{variable} is missing or unusable in the Control Plane environment; set it, then restart the Control Plane"
            ),
            Self::CredentialRejected => format!(
                "the provider refused the key in {variable} (HTTP 401/403); check that it is a valid key for this provider"
            ),
            Self::TransportUnavailable => {
                format!("{url} is unreachable (network, proxy, DNS or TLS)")
            }
            Self::HttpUnavailable => {
                format!("{url} answered an error status; check the provider, then retry")
            }
            Self::RedirectRefused => format!("{url} redirected; configure the final URL"),
            Self::InvalidResponse => format!("{url} returned a model list Fred cannot read"),
            Self::TooLarge => format!("{url} returned a model list above the size bound"),
            Self::Incomplete => {
                format!("{url} does not guarantee a complete model list")
            }
        };
        format!("source {}: {self}: {why}", source.source_id)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChatProvenance {
    SourceGuarantee,
    ApiMetadata,
}

/// License for the model itself. Keep the name and its reference together.
#[derive(Debug, Clone, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ModelLicense {
    #[schema(max_length = 256)]
    pub name: Option<String>,
    #[schema(max_length = 2048)]
    pub url: Option<String>,
}

impl ModelLicense {
    pub(super) fn from_fields(name: Option<&str>, url: Option<&str>) -> Option<Self> {
        let name = name
            .filter(|name| bounded_text(name, 256))
            .map(str::to_owned);
        let url = url
            .filter(|url| public_reference_url(url))
            .map(str::to_owned);
        (name.is_some() || url.is_some()).then_some(Self { name, url })
    }

    pub(super) fn is_valid(&self) -> bool {
        (self.name.is_some() || self.url.is_some())
            && self
                .name
                .as_deref()
                .is_none_or(|name| bounded_text(name, 256))
            && self.url.as_deref().is_none_or(public_reference_url)
    }
}

/// Typed extensions govern eligibility; provider capabilities only describe other uses.
/// Labels and limits, when present, are source-reported, never independently verified.
#[derive(Debug, Clone, Default, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(default)]
pub struct ModelMetadata {
    pub chat: Option<bool>,
    pub chat_provenance: Option<ChatProvenance>,
    /// Source-reported aptitude; absent means unknown, not unsupported.
    pub reasoning: Option<bool>,
    /// Explicit embedding aptitude from provider, source attestation or a complement; never chat.
    #[serde(default)]
    pub embedding: Option<bool>,
    #[serde(default)]
    pub rerank: Option<bool>,
    /// Accepts a recorded audio file for transcription. Realtime alone is insufficient.
    pub audio_transcription: Option<bool>,
    /// Source-reported image input; absent means unknown, not unsupported.
    #[serde(default)]
    pub vision: Option<bool>,
    pub display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<ModelLicense>,
    pub context_window_tokens: Option<i64>,
    pub max_input_tokens: Option<i64>,
    pub max_output_tokens: Option<i64>,
    pub reasoning_required: Option<bool>,
    pub reasoning_efforts: Option<Vec<String>>,
    pub reasoning_default: Option<String>,
    /// Format read from assistant responses.
    pub reasoning_transport: Option<String>,
    /// Format written into subsequent requests. Defaults to the read format if writable.
    pub reasoning_write_transport: Option<String>,
    pub reasoning_replay: Option<String>,
    /// Organization-owned chat defaults. Discovery never imports provider-supplied request bodies.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_parameters: Option<std::collections::BTreeMap<String, Value>>,
    pub tool_calling: Option<bool>,
    pub structured_output: Option<bool>,
    /// Bounded, provider-reported capabilities for catalogue descriptions only.
    /// They never grant eligibility for an inference endpoint.
    #[serde(default)]
    pub provider_capabilities: std::collections::BTreeMap<String, bool>,
    /// Each known property's origin: provider, models_dev or manual.
    pub provenance: std::collections::BTreeMap<String, String>,
}

#[derive(Serialize)]
pub(super) struct DiscoveredOffer {
    pub upstream_model_id: String,
    pub metadata: ModelMetadata,
}

pub(super) struct DiscoveredInventory {
    pub offers: Vec<DiscoveredOffer>,
    pub metadata_refresh: super::metadata::MetadataRefresh,
}

fn metadata(item: &Value, qualification: Qualification) -> ModelMetadata {
    let (chat, chat_provenance) = match qualification {
        Qualification::ChatSource => (Some(true), Some(ChatProvenance::SourceGuarantee)),
        Qualification::MixedCapabilitiesV1 => {
            let chat = item
                .get("capabilities")
                .and_then(|v| v.get("completion_chat"))
                .and_then(Value::as_bool);
            (chat, chat.map(|_| ChatProvenance::ApiMetadata))
        }
    };
    let positive = |key| item.get(key).and_then(Value::as_i64).filter(|v| *v > 0);
    let capability = |name: &str| match qualification {
        Qualification::MixedCapabilitiesV1 => item
            .get("capabilities")
            .and_then(|v| v.get(name))
            .and_then(Value::as_bool),
        Qualification::ChatSource => None,
    };
    // OpenRouter reports mandatory reasoning separately from the on/off default.
    let reasoning = &item["reasoning"];
    let mandatory = reasoning["mandatory"].as_bool();
    ModelMetadata {
        chat,
        chat_provenance,
        reasoning: capability("reasoning").or(mandatory.map(|_| true)),
        rerank: None,
        embedding: capability("embedding"),
        audio_transcription: item
            .get("capabilities")
            .and_then(|values| values.get("audio_transcription"))
            .and_then(Value::as_bool),
        vision: capability("vision"),
        display_name: ["name", "display_name"].iter().find_map(|key| {
            item.get(key)
                .and_then(Value::as_str)
                .filter(|s| bounded_text(s, 256))
                .map(str::to_owned)
        }),
        license: ModelLicense::from_fields(
            item["license"]
                .as_str()
                .or_else(|| item["license"]["name"].as_str()),
            item["license"]["url"]
                .as_str()
                .or_else(|| item["license_url"].as_str()),
        ),
        context_window_tokens: ["context_length", "max_model_len", "max_context_length"]
            .iter()
            .find_map(|key| positive(*key)),
        max_input_tokens: positive("max_input_tokens"),
        max_output_tokens: positive("max_output_tokens"),
        reasoning_required: capability("reasoning_required").or(mandatory),
        reasoning_efforts: item
            .get("reasoning_efforts")
            .and_then(Value::as_array)
            .or_else(|| reasoning["supported_efforts"].as_array())
            .filter(|values| values.len() <= 16)
            .and_then(|values| {
                values
                    .iter()
                    .map(|value| {
                        value
                            .as_str()
                            .filter(|value| bounded_text(value, 64))
                            .map(str::to_owned)
                    })
                    .collect()
            }),
        reasoning_default: item
            .get("reasoning_default")
            .and_then(Value::as_str)
            .or_else(|| reasoning["default_effort"].as_str())
            .filter(|value| bounded_text(value, 64))
            .map(str::to_owned),
        reasoning_transport: item
            .get("reasoning_transport")
            .and_then(Value::as_str)
            .filter(|value| valid_reasoning_read_transport(value))
            .map(str::to_owned),
        reasoning_write_transport: item
            .get("reasoning_write_transport")
            .and_then(Value::as_str)
            .filter(|value| REASONING_WRITE_TRANSPORTS.contains(value))
            .map(str::to_owned),
        reasoning_replay: item
            .get("reasoning_replay")
            .and_then(Value::as_str)
            .filter(|value| REASONING_REPLAYS.contains(value))
            .map(str::to_owned),
        tool_calling: capability("function_calling"),
        structured_output: capability("structured_output"),
        provider_capabilities: item
            .get("capabilities")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter(|(key, _)| bounded_text(key, 64))
            .filter_map(|(key, value)| value.as_bool().map(|value| (key.clone(), value)))
            .take(64)
            .collect(),
        ..Default::default()
    }
}

fn parse(
    bytes: &[u8],
    qualification: Qualification,
    complete_inventory_guaranteed: bool,
) -> Result<Vec<DiscoveredOffer>, DiscoveryFailure> {
    let payload: Value = serde_json::from_slice(bytes).map_err(|error| {
        if error.is_eof() {
            DiscoveryFailure::Incomplete
        } else {
            DiscoveryFailure::InvalidResponse
        }
    })?;
    let object = payload
        .as_object()
        .ok_or(DiscoveryFailure::InvalidResponse)?;
    let data = object
        .get("data")
        .and_then(Value::as_array)
        .ok_or(DiscoveryFailure::InvalidResponse)?;
    if data.len() > 4096 {
        return Err(DiscoveryFailure::TooLarge);
    }
    // Validate completeness signals before replacing the inventory. Other
    // envelope metadata can evolve independently of the model list.
    for (key, value) in object {
        let supported = match key.as_str() {
            "data" => true,
            "object" => value.as_str() == Some("list"),
            "complete" => value.as_bool() == Some(true),
            "has_more" | "partial" | "truncated" => value.as_bool() == Some(false),
            "first_id" | "last_id" => {
                object.get("has_more").and_then(Value::as_bool) == Some(false)
            }
            "next" | "next_cursor" | "next_page" | "next_page_token" | "continuation_token"
            | "pagination" | "paging" | "error" => value.is_null(),
            "links" => {
                value.as_object().is_some_and(|links| {
                    links.len() == 1 && links.get("next") == Some(&Value::Null)
                }) && object.contains_key("total_count")
            }
            "total_count" => {
                value.as_u64() == Some(data.len() as u64) && object.contains_key("links")
            }
            _ => true,
        };
        if !supported {
            return Err(DiscoveryFailure::Incomplete);
        }
    }
    let mut seen = HashSet::new();
    let mut offers = Vec::with_capacity(data.len());
    for item in data {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| bounded_text(s, 256))
            .ok_or(DiscoveryFailure::InvalidResponse)?;
        if !seen.insert(id) {
            return Err(DiscoveryFailure::InvalidResponse);
        }
        offers.push(DiscoveredOffer {
            upstream_model_id: id.to_owned(),
            metadata: metadata(item, qualification),
        });
    }
    if !complete_inventory_guaranteed {
        return Err(DiscoveryFailure::Incomplete);
    }
    Ok(offers)
}

fn client() -> Result<&'static reqwest::Client, DiscoveryFailure> {
    static CLIENT: OnceLock<Result<reqwest::Client, reqwest::Error>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(TIMEOUT)
                .build()
        })
        .as_ref()
        .map_err(|_| DiscoveryFailure::TransportUnavailable)
}

async fn fetch(
    url: &str,
    authentication: &DiscoveryAuthentication,
    qualification: Qualification,
    complete_inventory_guaranteed: bool,
    managed_token: Option<&str>,
) -> Result<Vec<DiscoveredOffer>, DiscoveryFailure> {
    let mut request = client()?
        .get(url)
        .header(header::ACCEPT, "application/json");
    let secret = if let Some(token) = managed_token {
        Some(token.to_owned())
    } else if let DiscoveryAuthentication::Bearer { secret_env_var, .. } = authentication {
        Some(
            crate::config::opt_env(secret_env_var)
                .ok_or(DiscoveryFailure::CredentialUnavailable)?,
        )
    } else if matches!(authentication, DiscoveryAuthentication::Managed) {
        return Err(DiscoveryFailure::CredentialUnavailable);
    } else {
        None
    };
    if let Some(secret) = secret {
        // Reuse the process environment loaded by ENV_FILE/dotenvy. No pod lookup.
        let mut bearer = header::HeaderValue::from_str(&format!("Bearer {secret}"))
            .map_err(|_| DiscoveryFailure::CredentialUnavailable)?;
        bearer.set_sensitive(true);
        request = request.header(header::AUTHORIZATION, bearer);
    }
    let mut response = request
        .send()
        .await
        .map_err(|_| DiscoveryFailure::TransportUnavailable)?;
    if response.status().is_redirection() {
        return Err(DiscoveryFailure::RedirectRefused);
    }
    if response.status() == StatusCode::PARTIAL_CONTENT {
        return Err(DiscoveryFailure::Incomplete);
    }
    if matches!(
        response.status(),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
    ) {
        return Err(DiscoveryFailure::CredentialRejected);
    }
    if response.status() != StatusCode::OK {
        return Err(DiscoveryFailure::HttpUnavailable);
    }
    // Any HTTP-level pagination/range or unsupported content encoding is refused.
    if response.headers().contains_key(header::LINK)
        || response.headers().contains_key(header::CONTENT_RANGE)
    {
        return Err(DiscoveryFailure::Incomplete);
    }
    if response
        .headers()
        .get(header::CONTENT_ENCODING)
        .is_some_and(|v| v != "identity")
    {
        return Err(DiscoveryFailure::InvalidResponse);
    }
    let expected_length = response.content_length();
    if expected_length.is_some_and(|size| size > MAX_BYTES as u64) {
        return Err(DiscoveryFailure::TooLarge);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| DiscoveryFailure::Incomplete)?
    {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err(DiscoveryFailure::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    if expected_length.is_some_and(|size| size != bytes.len() as u64) {
        return Err(DiscoveryFailure::Incomplete);
    }
    parse(&bytes, qualification, complete_inventory_guaranteed)
}

fn declared_offer(model: &DeclaredModel) -> DiscoveredOffer {
    DiscoveredOffer {
        upstream_model_id: model.id.clone(),
        metadata: ModelMetadata {
            chat: Some(model.audio_transcription != Some(true)),
            chat_provenance: Some(ChatProvenance::SourceGuarantee),
            audio_transcription: model.audio_transcription,
            reasoning: model.reasoning,
            embedding: None,
            rerank: None,
            vision: None,
            display_name: model.display_name.clone(),
            context_window_tokens: model.context_window_tokens,
            max_input_tokens: model.max_input_tokens,
            max_output_tokens: model.max_output_tokens,
            ..Default::default()
        },
    }
}

pub(super) async fn discover(
    source: &ModelSource,
) -> Result<DiscoveredInventory, DiscoveryFailure> {
    discover_with_token(source, None).await
}

pub(super) async fn discover_with_token(
    source: &ModelSource,
    token: Option<&str>,
) -> Result<DiscoveredInventory, DiscoveryFailure> {
    let mut offers = inventory(source, token).await?;
    for offer in &mut offers {
        if source.embedding_models.contains(&offer.upstream_model_id) {
            attest_embedding(&mut offer.metadata);
        }
        if source.inference.wire == ModelWire::Rerank {
            attest_rerank(&mut offer.metadata);
        }
    }
    let metadata_refresh = super::metadata::enrich(source, &mut offers).await;
    Ok(DiscoveredInventory {
        offers,
        metadata_refresh,
    })
}

/// The platform attestation overrides any chat qualification of the same offer.
fn attest_embedding(metadata: &mut ModelMetadata) {
    metadata.chat = Some(false);
    metadata.chat_provenance = Some(ChatProvenance::SourceGuarantee);
    metadata.reasoning = None;
    metadata.embedding = Some(true);
    metadata.rerank = Some(false);
    metadata.vision = Some(false);
}

fn attest_rerank(metadata: &mut ModelMetadata) {
    metadata.chat = Some(false);
    metadata.chat_provenance = Some(ChatProvenance::SourceGuarantee);
    metadata.reasoning = None;
    metadata.embedding = Some(false);
    metadata.rerank = Some(true);
    metadata.audio_transcription = Some(false);
    metadata.vision = Some(false);
}

async fn inventory(
    source: &ModelSource,
    token: Option<&str>,
) -> Result<Vec<DiscoveredOffer>, DiscoveryFailure> {
    match &source.inventory {
        SourceInventory::Declared { models } => Ok(models.iter().map(declared_offer).collect()),
        SourceInventory::Discovered {
            url,
            authentication,
            qualification,
            complete_inventory_guaranteed,
        } => tokio::time::timeout(
            TIMEOUT,
            fetch(
                url,
                authentication,
                *qualification,
                *complete_inventory_guaranteed,
                token,
            ),
        )
        .await
        .unwrap_or(Err(DiscoveryFailure::TransportUnavailable)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_complete_openai_inventory_with_extra_metadata() {
        let payload = br#"{
            "object":"list",
            "first_id":"model-a",
            "last_id":"model-b",
            "has_more":false,
            "metadata":{"revision":2},
            "data":[{"id":"model-a"},{"id":"model-b"}]
        }"#;

        let offers = parse(payload, Qualification::MixedCapabilitiesV1, true).unwrap();

        assert_eq!(offers[0].upstream_model_id, "model-a");
        assert_eq!(offers[1].upstream_model_id, "model-b");
    }

    #[test]
    fn accepts_complete_inventory_with_pagination_metadata() {
        let payload = br#"{"data":[{"id":"vendor/model"}],"links":{"next":null},"total_count":1}"#;

        let offers = parse(payload, Qualification::MixedCapabilitiesV1, true).unwrap();

        assert_eq!(offers[0].upstream_model_id, "vendor/model");
    }

    #[test]
    fn rejects_unverified_inventory_with_pagination_metadata() {
        let payloads = [
            r#"{"data":[{"id":"model-a"}],"last_id":"model-a","has_more":true}"#,
            r#"{"data":[{"id":"model-a"}],"last_id":"model-a"}"#,
            r#"{"data":[],"has_more":false,"next_cursor":"page-2"}"#,
            r#"{"data":[],"pagination":{"has_more":true}}"#,
            r#"{"data":[{"id":"vendor/model"}],"links":{"next":"/models?offset=1"},"total_count":1}"#,
            r#"{"data":[{"id":"vendor/model"}],"links":{"next":null},"total_count":2}"#,
            r#"{"data":[{"id":"vendor/model"}],"links":{"next":null}}"#,
            r#"{"data":[{"id":"vendor/model"}],"total_count":1}"#,
        ];

        for payload in payloads {
            assert!(matches!(
                parse(payload.as_bytes(), Qualification::MixedCapabilitiesV1, true),
                Err(DiscoveryFailure::Incomplete)
            ));
        }
    }

    #[test]
    fn file_transcription_is_eligible_without_chat_or_embedding() {
        let metadata = metadata(
            &serde_json::json!({
                "id": "unrelated-name",
                "capabilities": {
                    "completion_chat": false,
                    "completion_fim": true,
                    "classification": false,
                    "audio_transcription": true,
                    "ignored_non_boolean": "true"
                }
            }),
            Qualification::MixedCapabilitiesV1,
        );
        assert!(metadata.provider_capabilities["completion_fim"]);
        assert!(!metadata.provider_capabilities["classification"]);
        assert!(metadata.provider_capabilities["audio_transcription"]);
        assert!(
            !metadata
                .provider_capabilities
                .contains_key("ignored_non_boolean")
        );
        assert_eq!(metadata.chat, Some(false));
        assert_eq!(metadata.embedding, None);
        assert_eq!(metadata.audio_transcription, Some(true));
    }

    #[test]
    fn provider_reports_independent_read_and_write_formats() {
        for (read, write, expected) in [
            ("reasoning", "reasoning_content", Some("reasoning_content")),
            ("reasoning_content", "reasoning", Some("reasoning")),
            ("text_tags", "text_tags", None),
        ] {
            let detected = metadata(
                &serde_json::json!({
                    "reasoning_transport":read,
                    "reasoning_write_transport":write,
                    "reasoning_replay":"assistant_message",
                }),
                Qualification::ChatSource,
            );
            assert_eq!(detected.reasoning_transport.as_deref(), Some(read));
            assert_eq!(detected.reasoning_write_transport.as_deref(), expected);
            assert_eq!(
                detected.reasoning_replay.as_deref(),
                Some("assistant_message")
            );
        }
    }

    #[test]
    fn descriptive_capabilities_are_bounded_and_survive_complement_projection() {
        let mut capabilities: serde_json::Map<String, Value> = (0..80)
            .map(|index| (format!("capability_{index:02}"), Value::Bool(true)))
            .collect();
        capabilities.insert("x".repeat(65), Value::Bool(true));
        let detected = metadata(
            &serde_json::json!({"capabilities": capabilities}),
            Qualification::MixedCapabilitiesV1,
        );
        assert_eq!(detected.provider_capabilities.len(), 64);
        assert!(!detected.provider_capabilities.contains_key(&"x".repeat(65)));
        let projected = super::super::metadata::project(
            &serde_json::to_value(&detected).unwrap(),
            &serde_json::json!({"display_name": "Complemented"}),
        )
        .unwrap();
        assert_eq!(
            projected.provider_capabilities,
            detected.provider_capabilities
        );
        assert!(
            super::super::metadata::project(
                &serde_json::to_value(detected).unwrap(),
                &serde_json::json!({"provider_capabilities": {"classification": true}}),
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn a_declared_list_is_published_without_network_or_secret() {
        let source: ModelSource = serde_json::from_value(serde_json::json!({
            "source_id":"apim","revision":1,"enabled":true,"models_dev_enabled":false,
            "inventory":{"kind":"declared","models":[
                {"id":"gpt-4o","display_name":"GPT-4o","reasoning":false,
                    "context_window_tokens":128000,"max_input_tokens":100,"max_output_tokens":200},
                {"id":"bare"},
            ]},
            "inference":{"credential_binding":"b","api_root":"https://gateway.invalid/v1",
                "wire":"openai_chat","route":"standard","dialect":"openai_compatible",
                "auth":{"kind":"none"}},
            "visibility_scope":"account"}))
        .unwrap();
        let offers = discover(&source).await.unwrap();
        let mut expected = serde_json::json!([
            {"upstream_model_id":"gpt-4o","metadata":{"chat":true,
                "chat_provenance":"source_guarantee","reasoning":false,
                "embedding":null,"vision":null,"display_name":"GPT-4o","context_window_tokens":128000,
                "max_input_tokens":100,"max_output_tokens":200}},
            {"upstream_model_id":"bare","metadata":{"chat":true,
                "chat_provenance":"source_guarantee","reasoning":null,
                "embedding":null,"vision":null,"display_name":null,"context_window_tokens":null,
                "max_input_tokens":null,"max_output_tokens":null}},
        ]);
        for offer in expected.as_array_mut().unwrap() {
            let mut metadata: ModelMetadata =
                serde_json::from_value(offer["metadata"].clone()).unwrap();
            for field in &[
                "chat",
                "reasoning",
                "display_name",
                "context_window_tokens",
                "max_input_tokens",
                "max_output_tokens",
            ] {
                if offer["metadata"][*field] != Value::Null {
                    metadata
                        .provenance
                        .insert((*field).into(), "provider".into());
                }
            }
            offer["metadata"] = serde_json::to_value(metadata).unwrap();
        }
        assert_eq!(serde_json::to_value(offers.offers).unwrap(), expected);
    }

    #[test]
    fn reasoning_is_a_discovered_boolean_never_a_name_guess() {
        for (value, expected) in [
            (serde_json::json!(true), Some(true)),
            (serde_json::json!(false), Some(false)),
            (serde_json::json!(null), None),
            (serde_json::json!("true"), None),
        ] {
            let item =
                serde_json::json!({"id": "arbitrary-model", "capabilities": {"reasoning": value}});
            assert_eq!(
                metadata(&item, Qualification::MixedCapabilitiesV1).reasoning,
                expected
            );
        }
        let item = serde_json::json!({"id": "mistral-small-latest"});
        assert_eq!(
            metadata(&item, Qualification::MixedCapabilitiesV1).reasoning,
            None
        );
    }

    #[test]
    fn reasoning_enabled_by_default_is_not_always_mandatory() {
        let payload = br#"{"data":[
            {"id":"required","reasoning":{"mandatory":true,"default_enabled":true,
                "supported_efforts":["max","high","low"],"default_effort":"high"}},
            {"id":"optional","reasoning":{"mandatory":false,"default_enabled":true}},
            {"id":"unknown","reasoning":{"default_enabled":true}}
        ]}"#;
        let offers = parse(payload, Qualification::ChatSource, true).unwrap();
        let required = &offers[0].metadata;
        assert_eq!(required.reasoning, Some(true));
        assert_eq!(required.reasoning_required, Some(true));
        assert_eq!(required.reasoning_default.as_deref(), Some("high"));
        assert_eq!(
            required.reasoning_efforts.as_ref().unwrap(),
            &["max", "high", "low"]
        );
        assert_eq!(offers[1].metadata.reasoning, Some(true));
        assert_eq!(offers[1].metadata.reasoning_required, Some(false));
        assert_eq!(offers[2].metadata.reasoning_required, None);
    }

    #[tokio::test]
    async fn an_attested_embedding_offer_is_never_chat() {
        let source: ModelSource = serde_json::from_value(serde_json::json!({
            "source_id":"s","revision":1,"enabled":true,"models_dev_enabled":false,
            "inventory":{"kind":"declared","models":[{"id":"chat"},{"id":"embed"}]},
            "inference":{"credential_binding":"b","api_root":"https://gateway.invalid/v1",
                "wire":"openai_chat","route":"standard","dialect":"openai",
                "auth":{"kind":"api_key"}},
            "visibility_scope":"account","embedding_models":["embed"]}))
        .unwrap();
        let offers = discover(&source).await.unwrap().offers;
        let (chat, embed) = (&offers[0].metadata, &offers[1].metadata);
        assert_eq!((chat.chat, chat.embedding), (Some(true), None));
        assert_eq!(
            (embed.chat, embed.embedding, embed.vision),
            (Some(false), Some(true), Some(false))
        );
    }

    #[tokio::test]
    async fn a_declared_rerank_source_publishes_only_rerank_offers() {
        let source: ModelSource = serde_json::from_value(serde_json::json!({
            "source_id":"rerank","revision":1,"enabled":true,
            "inventory":{"kind":"declared","models":[{"id":"ranker"}]},
            "inference":{"credential_binding":"b","api_root":"https://gateway.invalid/v1",
                "wire":"rerank","route":"standard","dialect":"openai_compatible",
                "auth":{"kind":"api_key"}},
            "visibility_scope":"account"}))
        .unwrap();
        source.validate().unwrap();
        let offers = discover(&source).await.unwrap();
        let metadata = &offers.offers[0].metadata;
        assert_eq!(
            (metadata.chat, metadata.embedding, metadata.rerank),
            (Some(false), Some(false), Some(true))
        );
    }

    #[test]
    fn discovery_reads_explicit_license_fields() {
        let licensed = metadata(
            &serde_json::json!({"license":"MIT","license_url":"https://example.org/license"}),
            Qualification::MixedCapabilitiesV1,
        )
        .license
        .unwrap();
        assert_eq!(licensed.name.as_deref(), Some("MIT"));
        assert_eq!(licensed.url.as_deref(), Some("https://example.org/license"));

        let unknown = metadata(
            &serde_json::json!({"open_weights":true,"license_url":"http://example.org/license"}),
            Qualification::MixedCapabilitiesV1,
        );
        assert!(unknown.license.is_none());
    }

    #[test]
    fn vision_is_a_discovered_boolean() {
        let item =
            serde_json::json!({"id":"m","capabilities":{"completion_chat":true,"vision":true}});
        assert_eq!(
            metadata(&item, Qualification::MixedCapabilitiesV1).vision,
            Some(true)
        );
        assert_eq!(metadata(&item, Qualification::ChatSource).vision, None);
    }

    #[tokio::test]
    async fn a_provider_refusing_the_key_is_a_rejected_credential() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1/models", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 1024];
            let _ = socket.read(&mut request).await;
            let _ = socket
                .write_all(b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n")
                .await;
        });
        let outcome = fetch(
            &url,
            &DiscoveryAuthentication::Public,
            Qualification::MixedCapabilitiesV1,
            true,
            None,
        )
        .await;
        assert!(matches!(outcome, Err(DiscoveryFailure::CredentialRejected)));
    }

    #[test]
    fn the_operator_diagnosis_names_source_variable_and_endpoint() {
        let source: ModelSource = serde_json::from_value(serde_json::json!({
            "source_id":"mistral","revision":1,"enabled":true,
            "inventory":{"kind":"discovered","url":"https://api.mistral.ai/v1/models",
                "authentication":{"mode":"bearer","secret_env_var":"MISTRAL_API_KEY", // pragma: allowlist secret
                    "provider_scopes":["GET /v1/models"],"authority":"discovery_and_inference",
                    "accept_inference_authority":true},
                "qualification":"mixed_capabilities_v1","complete_inventory_guaranteed":true},
            "inference":{"credential_binding":"mistral","api_root":"https://api.mistral.ai/v1",
                "wire":"openai_chat","route":"standard","dialect":"mistral",
                "auth":{"kind":"api_key"}},
            "visibility_scope":"account"}))
        .unwrap();
        assert_eq!(
            DiscoveryFailure::CredentialUnavailable.explain(&source),
            "source mistral: credential_unavailable: MISTRAL_API_KEY is missing or unusable \
             in the Control Plane environment; set it, then restart the Control Plane"
        );
        assert!(
            DiscoveryFailure::CredentialRejected
                .explain(&source)
                .contains("refused the key in MISTRAL_API_KEY")
        );
        assert!(
            DiscoveryFailure::TransportUnavailable
                .explain(&source)
                .contains("https://api.mistral.ai/v1/models is unreachable")
        );
    }
}
