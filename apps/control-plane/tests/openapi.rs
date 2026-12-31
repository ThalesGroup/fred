// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! The offline contract must describe the wire format, not just compile.
use control_plane::{
    api,
    domain::{Role, Space, SpaceKind},
    roles::PlatformRole,
};
use serde_json::{Value, json};
use std::{collections::BTreeSet, process::Command};
use uuid::Uuid;

fn schema() -> Value {
    serde_json::to_value(api::openapi()).unwrap()
}

#[test]
fn invalid_upload_warning_stops_startup_before_services_are_contacted() {
    for (warning, diagnostic) in [
        (
            json!({"severity": "warning", "messages": {"en": " "}}),
            "platform.frontend.upload_warning.messages",
        ),
        (
            json!({"severity": "private-invalid-value", "messages": {"en": "Notice"}}),
            "invalid configuration YAML at line",
        ),
    ] {
        let mut config: Value =
            serde_yaml_ng::from_str(include_str!("../config/configuration.yaml")).unwrap();
        config["platform"]["frontend"] = json!({"upload_warning": warning});
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), serde_yaml_ng::to_string(&config).unwrap()).unwrap();
        let output = Command::new(env!("CARGO_BIN_EXE_control-plane"))
            .arg("serve")
            .env("CONFIG_FILE", file.path())
            .env("ENV_FILE", "/does/not/exist")
            .output()
            .unwrap();
        assert!(!output.status.success());
        let error = String::from_utf8_lossy(&output.stderr);
        assert!(error.contains(diagnostic), "{error}");
        assert!(!error.contains("private-invalid-value"));
    }
}

#[test]
fn upload_warning_is_only_exposed_in_the_authenticated_user_contract() {
    let api = schema();
    let schemas = &api["components"]["schemas"];
    assert!(
        schemas["FrontendConfig"]["properties"]
            .get("upload_warning")
            .is_none()
    );
    assert!(schemas["Me"]["properties"].get("upload_warning").is_some());
    assert!(
        api["paths"]["/control-plane/v1/me"]["get"]
            .get("security")
            .is_none()
    );
    assert!(!api["security"].as_array().unwrap().is_empty());
    assert_eq!(
        schemas["UploadWarningSeverity"]["enum"],
        json!(["info", "warning", "error", "success"])
    );
    let messages = &schemas["UploadWarning"]["properties"]["messages"];
    assert_eq!(messages["minProperties"], 1);
    assert_eq!(messages["maxProperties"], 32);
    assert_eq!(messages["additionalProperties"]["maxLength"], 4096);
    assert_eq!(messages["additionalProperties"]["pattern"], r"\S");
}

#[test]
fn personal_avatar_uses_one_versioned_authenticated_resource() {
    let api = schema();
    let path = &api["paths"]["/control-plane/v1/users/me/avatar"];
    assert_eq!(path["get"]["operationId"], "get_my_avatar");
    assert_eq!(path["put"]["operationId"], "put_my_avatar");
    assert_eq!(path["delete"]["operationId"], "delete_my_avatar");
    assert!(
        path["get"]["responses"]["200"]["content"]
            .get("image/png")
            .is_some()
    );
    assert!(
        path["put"]["requestBody"]["content"]
            .get("multipart/form-data")
            .is_some()
    );
    for method in ["get", "put", "delete"] {
        assert!(path[method]["responses"].get("401").is_some());
        assert!(path[method]["responses"].get("403").is_some());
        assert!(path[method]["responses"].get("204").is_some());
    }
    assert!(
        api["security"]
            .as_array()
            .is_some_and(|security| !security.is_empty())
    );
    assert!(api["paths"].get("/users/me/avatar").is_none());
}

#[test]
fn immediate_deletion_is_an_optional_query_on_the_cleanup_routes() {
    let api = schema();
    for path in [
        "/control-plane/v1/documents/{id}",
        "/control-plane/v1/spaces/{id}",
        "/control-plane/v1/spaces/{space_id}/sessions/{session_id}",
    ] {
        let parameter = api["paths"][path]["delete"]["parameters"]
            .as_array()
            .unwrap()
            .iter()
            .find(|parameter| parameter["name"] == "immediate")
            .unwrap();
        assert_eq!(parameter["in"], "query");
        assert_ne!(parameter["required"], true);
        assert_eq!(parameter["schema"]["type"], "boolean");
    }
}

#[test]
fn attachment_readiness_is_required_and_independent_of_processing() {
    let api = schema();
    let attachment = &api["components"]["schemas"]["Attachment"];
    assert!(
        attachment["required"]
            .as_array()
            .unwrap()
            .contains(&json!("ready"))
    );
    assert_eq!(attachment["properties"]["ready"]["type"], "boolean");
    assert!(attachment["properties"].get("processing").is_some());
    assert!(
        attachment["required"]
            .as_array()
            .unwrap()
            .contains(&json!("preview_path"))
    );
    assert_eq!(
        attachment["properties"]["preview_path"]["type"],
        json!(["string", "null"])
    );
}

#[test]
fn processing_descriptor_requires_nullable_placement_fields() {
    let api = schema();
    let descriptor = &api["components"]["schemas"]["Descriptor"];
    let required = descriptor["required"].as_array().unwrap();
    for field in ["folder_id", "folder_path", "session_id"] {
        assert!(required.contains(&json!(field)), "{field}");
        let types = descriptor["properties"][field]["type"].as_array().unwrap();
        assert!(
            types.contains(&json!("string")) && types.contains(&json!("null")),
            "{field}"
        );
    }
}

#[test]
fn cli_help_exposes_authenticated_import_without_operator_creation() {
    let output = Command::new(env!("CARGO_BIN_EXE_control-plane"))
        .arg("--help")
        .env("CONFIG_FILE", "/nonexistent/manager-configuration")
        .env("ENV_FILE", "/nonexistent/manager-env")
        .output()
        .unwrap();
    assert!(output.status.success());
    let help = String::from_utf8(output.stdout).unwrap();
    assert!(help.contains("import-provisioning"));
    assert!(!help.contains("create-org"));
}

#[test]
fn offline_command_is_deterministic_without_runtime_configuration() {
    let run = || {
        Command::new(env!("CARGO_BIN_EXE_control-plane"))
            .arg("generate-openapi")
            .env("CONFIG_FILE", "/nonexistent/manager-configuration")
            .env("ENV_FILE", "/nonexistent/manager-env")
            .output()
            .unwrap()
    };
    let first = run();
    assert!(
        first.status.success(),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    assert!(first.stderr.is_empty());
    assert_eq!(first.stdout, run().stdout);
    assert_eq!(
        serde_json::from_slice::<Value>(&first.stdout).unwrap(),
        schema()
    );
}

#[test]
fn all_registered_routes_have_a_unique_operation_and_auth_contract() {
    let api = schema();
    let paths = api["paths"].as_object().unwrap();
    let mut actual = BTreeSet::new();
    let mut ids = BTreeSet::new();
    for (path, item) in paths {
        for (method, operation) in item.as_object().unwrap() {
            actual.insert(format!(
                "{method} {}",
                path.strip_prefix("/control-plane/v1").unwrap()
            ));
            assert!(ids.insert(operation["operationId"].as_str().unwrap()));
            for param in operation["parameters"].as_array().into_iter().flatten() {
                if param["in"] == "path" {
                    assert!(path.contains(&format!("{{{}}}", param["name"].as_str().unwrap())));
                    assert_eq!(param["required"], true);
                }
            }
            if matches!(
                (method.as_str(), path.as_str()),
                (
                    "get",
                    "/control-plane/v1/healthz"
                        | "/control-plane/v1/frontend/config"
                        | "/control-plane/v1/mcp-oauth/callback"
                )
            ) {
                assert_eq!(operation["security"], json!([{}]));
            } else {
                assert!(operation.get("security").is_none());
                assert!(
                    operation["responses"].get("401").is_some(),
                    "{method} {path} must declare a 401 response"
                );
            }
        }
    }
    let expected = [
        "get /healthz",
        "get /agent-actions/{id}",
        "post /agent-actions/{id}/acceptance",
        "post /agent-actions/{id}/refusal",
        "get /organizations/{organization_id}/applications",
        "post /organizations/{organization_id}/applications",
        "put /organizations/{organization_id}/applications/{application_id}",
        "get /spaces/{space_id}/applications",
        "get /frontend/config",
        "get /me/onboarding",
        "post /me/organization-assignment",
        "get /spaces/{organization_id}/sso",
        "put /spaces/{organization_id}/sso",
        "put /spaces/{organization_id}/sso/discovery",
        "get /spaces/{organization_id}/personal-retention",
        "put /spaces/{organization_id}/personal-retention",
        "post /users/me/onboarding",
        "post /users/me/onboarding/complete",
        "get /admin/platform/ui-settings",
        "put /admin/platform/ui-settings",
        "post /gcu",
        "post /bootstrap/platform-admin",
        "get /me",
        "get /users/me/avatar",
        "get /spaces/{space_id}/users/{user_id}/avatar",
        "put /users/me/avatar",
        "delete /users/me/avatar",
        "get /users/me/context",
        "put /users/me/context",
        "get /users/me/preferences",
        "get /users/me/context",
        "put /users/me/context",
        "patch /users/me/preferences",
        "get /me/spaces",
        "get /me/access-events",
        "get /notices",
        "get /notices/manage",
        "post /notices",
        "put /notices/{id}",
        "delete /notices/{id}",
        "put /notices/{id}/acknowledgement",
        "post /analytics/query",
        "post /me/personal-space",
        "post /spaces",
        "delete /spaces/{id}",
        "patch /spaces/{id}",
        "get /organizations/{organization_id}/teams",
        "get /organizations/{organization_id}/resources",
        "get /spaces/{space_id}/context",
        "put /spaces/{space_id}/context",
        "get /spaces/{space_id}/context-chain",
        "get /spaces/{id}/discovery",
        "get /spaces/{id}/projects",
        "post /spaces/{id}/join",
        "get /spaces/{id}/conversation-retention",
        "put /spaces/{id}/conversation-retention",
        "get /spaces/{id}/avatar",
        "put /spaces/{id}/avatar",
        "delete /spaces/{id}/avatar",
        "delete /spaces/{id}/members/{user}",
        "get /spaces/{id}/join-link",
        "post /spaces/{id}/join-link",
        "delete /spaces/{id}/join-link",
        "get /team-join-links/{token}",
        "post /team-join-links/{token}",
        "get /deletions/{operation_id}",
        "get /spaces/{space_id}/powerpoint-template",
        "put /spaces/{space_id}/powerpoint-template",
        "delete /spaces/{space_id}/powerpoint-template",
        "get /spaces/{space_id}/powerpoint-template/{file_id}/content",
        "get /spaces/{space_id}/powerpoint-template/settings",
        "put /spaces/{space_id}/powerpoint-template/settings",
        "post /spaces/{space_id}/powerpoint-template/prepare",
        "get /powerpoint-uploads/{request_key}",
        "get /capability-preparations/worker",
        "get /capability-preparations/{id}",
        "get /capability-preparations/{id}/content",
        "post /capability-preparations/{id}/confirm",
        "get /capability-preparations/cleanup",
        "post /capability-preparations/{id}/cleaned",
        "get /spaces/{id}/deletion",
        "get /spaces/{id}/members",
        "get /spaces/{id}/member-candidates",
        "put /spaces/{id}/roles/{role}/{user}",
        "delete /spaces/{id}/roles/{role}/{user}",
        "post /folders",
        "patch /folders/{id}",
        "delete /folders/{id}",
        "put /folders/{id}/parent",
        "post /folders/{id}/documents",
        "post /folders/{id}/documents/preflight",
        "post /folders/{id}/documents/copies",
        "get /spaces/{id}/entries",
        "get /spaces/{id}/storage",
        "get /spaces/{id}/document-uploads",
        "get /spaces/{id}/document-activity",
        "get /document-uploads/{id}",
        "put /document-uploads/{id}/acknowledgment",
        "get /documents/{id}/content",
        "delete /documents/{id}",
        "patch /documents/{id}",
        "put /documents/{id}/folder",
        "get /documents/{id}/versions",
        "post /documents/{id}/versions",
        "post /documents/{id}/versions/copies",
        "get /documents/{id}/versions/{version_id}/content",
        "post /documents/{id}/processing",
        "get /documents/{id}/processing",
        "get /documents/{id}/preview",
        "put /documents/{id}/retrievable",
        "get /document-processing/retrievable/{id}",
        "post /document-processing/retrievable/{id}",
        "post /document-processing/retrievable/{id}/abandon",
        "get /document-processing/{id}/work",
        "post /document-processing/{id}/claim",
        "post /document-processing/{id}/commit",
        "post /document-processing/{id}/abandon",
        "post /document-processing/{id}/vectors",
        "post /document-processing/{id}/writes",
        "get /document-processing/{id}/original",
        "post /document-processing/vector-reindex/{id}/claim",
        "post /document-processing/vector-reindex/{id}",
        "get /document-processing/vector-reindex/retired",
        "post /document-processing/vector-reindex/retired",
        "get /document-processing/cleanup",
        "post /document-processing/cleanup",
        "post /authorize/document",
        "post /authorize/scope",
        "get /users/platform-roles",
        "put /users/{user}/platform-roles/{role}",
        "delete /users/{user}/platform-roles/{role}",
        "get /admin/teams",
        "get /admin/organizations",
        "get /admin/organizations/candidates",
        "post /admin/organizations",
        "get /admin/organizations/{id}",
        "patch /admin/organizations/{id}",
        "post /authorize/platform",
        "post /authorize/space",
        "post /import-export/import",
        "get /mcp-oauth/callback",
        "post /mcp-oauth/credentials/{connection_id}",
        "get /spaces/{space_id}/mcp-oauth/connections",
        "post /spaces/{space_id}/mcp-oauth/connections/{connection_id}",
        "delete /spaces/{space_id}/mcp-oauth/connections/{connection_id}",
        "get /spaces/{space_id}/mcp-connections",
        "post /spaces/{space_id}/mcp-connections",
        "put /spaces/{space_id}/mcp-connections/{id}",
        "post /spaces/{space_id}/mcp-connections/{id}/test",
        "post /spaces/{space_id}/mcp-connections/{id}/publish",
        "get /spaces/{space_id}/mcp-credentials",
        "get /organizations/{organization_id}/agents",
        "get /organizations/{organization_id}/capabilities",
        "post /organizations/{organization_id}/capabilities/{source_id}/refresh",
        "put /organizations/{organization_id}/capabilities/{source_id}/{capability_id}/auto-add",
        "get /organizations/{organization_id}/capabilities/{source_id}/{capability_id}/revoke-impact",
        "get /organizations/{organization_id}/models",
        "post /organizations/{organization_id}/models/reasoning-test/runtime",
        "get /organizations/{organization_id}/model-policy",
        "put /organizations/{organization_id}/model-policy",
        "post /organizations/{organization_id}/model-sources",
        "put /organizations/{organization_id}/model-sources/{source_id}",
        "delete /organizations/{organization_id}/model-sources/{source_id}",
        "put /organizations/{organization_id}/model-sources/{source_id}/metadata",
        "get /organizations/{organization_id}/resource-activations",
        "get /organizations/{organization_id}/resource-activation",
        "put /organizations/{organization_id}/resource-activation",
        "get /organizations/{organization_id}/resource-activation/teams",
        "get /organizations/{organization_id}/vector-reindex",
        "post /organizations/{organization_id}/vector-reindex",
        "post /organizations/{organization_id}/model-sources/{source_id}/refresh",
        "get /spaces/{space_id}/models",
        "put /spaces/{space_id}/model-policy",
        "get /spaces/{space_id}/agent-templates",
        "post /spaces/{space_id}/agent-templates/{template_id}/creation-assistant/draft",
        "post /spaces/{space_id}/agent-templates/{template_id}/creation-assistant/runtime",
        "post /spaces/{space_id}/agent-templates/{template_id}/creation-assistant/starter-prompts",
        "get /spaces/{organization_id}/prompt-settings/common",
        "put /spaces/{organization_id}/prompt-settings/common",
        "get /spaces/{organization_id}/prompt-settings/{assistant}",
        "patch /spaces/{organization_id}/prompt-settings/{assistant}",
        "delete /spaces/{organization_id}/prompt-settings/{assistant}",
        "get /spaces/{organization_id}/home",
        "get /spaces/{organization_id}/home/projects",
        "get /spaces/{organization_id}/home-candidates",
        "get /spaces/{organization_id}/home-settings",
        "put /spaces/{organization_id}/home-settings",
        "get /spaces/{organization_id}/inactive-sessions",
        "get /spaces/{space_id}/capability-policies",
        "put /spaces/{space_id}/capability-policies/{source_id}",
        "get /spaces/{space_id}/prompt-categories",
        "post /spaces/{space_id}/prompt-categories",
        "patch /spaces/{space_id}/prompt-categories/{category_id}",
        "delete /spaces/{space_id}/prompt-categories/{category_id}",
        "put /spaces/{space_id}/prompts/{prompt_id}/favorite",
        "delete /spaces/{space_id}/prompts/{prompt_id}/favorite",
        "get /me/marketplaces",
        "get /me/marketplace-proposal-spaces",
        "get /spaces/{marketplace_space_id}/marketplace/entries",
        "get /spaces/{marketplace_space_id}/marketplace/entries/{entry_id}",
        "get /spaces/{marketplace_space_id}/marketplace/proposals",
        "post /spaces/{marketplace_space_id}/marketplace/proposals",
        "get /spaces/{marketplace_space_id}/marketplace/proposals/{proposal_id}",
        "put /spaces/{marketplace_space_id}/marketplace/proposals/{proposal_id}/decision",
        "put /spaces/{marketplace_space_id}/marketplace/proposals/{proposal_id}/cancellation",
        "put /spaces/{marketplace_space_id}/marketplace/entries/{entry_id}/withdrawal",
        "post /spaces/{marketplace_space_id}/marketplace/entries/{entry_id}/installations",
        "post /spaces/{marketplace_space_id}/marketplace/entries/{entry_id}/use",
        "get /spaces/{space_id}/marketplace-installations/{installation_id}",
        "get /spaces/{space_id}/context",
        "put /spaces/{space_id}/context",
        "get /spaces/{space_id}/context-chain",
        "get /spaces/{space_id}/prompts",
        "post /spaces/{space_id}/prompts",
        "get /spaces/{space_id}/prompts/{prompt_id}",
        "patch /spaces/{space_id}/prompts/{prompt_id}",
        "delete /spaces/{space_id}/prompts/{prompt_id}",
        "post /spaces/{space_id}/agent-instances",
        "get /spaces/{space_id}/agent-instances",
        "get /spaces/{space_id}/agent-instances/callable",
        "get /spaces/{space_id}/agent-instances/inherited",
        "get /spaces/{space_id}/agent-instances/inherited/candidates",
        "put /spaces/{space_id}/agent-instances/inherited/{agent_instance_id}",
        "delete /spaces/{space_id}/agent-instances/inherited/{agent_instance_id}",
        "get /spaces/{space_id}/agent-instances/{agent_instance_id}",
        "get /spaces/{space_id}/agent-instances/{agent_instance_id}/runtime",
        "post /spaces/{space_id}/agent-instances/{agent_instance_id}/runtime",
        "post /spaces/{space_id}/agent-instances/profiles",
        "post /spaces/{space_id}/agent-instances/{agent_instance_id}/prepare-execution",
        "post /spaces/{space_id}/agent-instances/{agent_instance_id}/transcriptions",
        "patch /spaces/{space_id}/agent-instances/{agent_instance_id}",
        "delete /spaces/{space_id}/agent-instances/{agent_instance_id}",
        "get /spaces/{space_id}/agent-instances/{agent_instance_id}/memory",
        "post /spaces/{space_id}/agent-instances/{agent_instance_id}/memory",
        "patch /spaces/{space_id}/agent-instances/{agent_instance_id}/memory/{note_id}",
        "delete /spaces/{space_id}/agent-instances/{agent_instance_id}/memory/{note_id}",
        "post /spaces/{space_id}/agent-instances/{agent_instance_id}/memory/proposals/{proposal_id}",
        "post /spaces/{space_id}/sessions",
        "get /spaces/{space_id}/sessions",
        "post /spaces/{space_id}/sessions/search",
        "get /spaces/{space_id}/sessions/{session_id}",
        "patch /spaces/{space_id}/sessions/{session_id}",
        "delete /spaces/{space_id}/sessions/{session_id}",
        "post /spaces/{space_id}/sessions/{session_id}/generated-title",
        "post /spaces/{space_id}/sessions/{session_id}/prompt-uses",
        "post /spaces/{space_id}/sessions/{session_id}/exchanges/{exchange_id}/usage",
        "post /spaces/{space_id}/sessions/{session_id}/children",
        "post /spaces/{space_id}/sessions/{session_id}/forks",
        "get /session-forks/{session_id}/work",
        "post /session-forks/{session_id}/confirm",
        "post /session-forks/{session_id}/files",
        "post /spaces/{space_id}/sessions/{session_id}/attachments",
        "get /spaces/{space_id}/sessions/{session_id}/attachments",
        "get /spaces/{space_id}/sessions/{session_id}/files",
        "post /spaces/{space_id}/sessions/{session_id}/files",
        "get /spaces/{space_id}/sessions/{session_id}/files/write-target",
        "get /spaces/{space_id}/sessions/{session_id}/files/{document_id}/content",
        "get /spaces/{space_id}/sessions/{session_id}/files/{document_id}/preview",
        "get /spaces/{space_id}/sessions/{session_id}/attachments/{document_id}/content",
        "delete /spaces/{space_id}/sessions/{session_id}/attachments/{document_id}",
        "get /spaces/{space_id}/skills",
        "post /spaces/{space_id}/skills",
        "get /spaces/{space_id}/skills/scope",
        "get /spaces/{space_id}/skills/scope/{skill_id}",
        "get /spaces/{space_id}/skills/{skill_id}",
        "put /spaces/{space_id}/skills/{skill_id}",
        "delete /spaces/{space_id}/skills/{skill_id}",
        "get /spaces/{space_id}/processes",
        "post /spaces/{space_id}/processes",
        "get /spaces/{space_id}/processes/{process_id}",
        "delete /spaces/{space_id}/processes/{process_id}",
        "put /spaces/{space_id}/processes/{process_id}/draft",
        "post /spaces/{space_id}/processes/{process_id}/publish",
        "post /spaces/{space_id}/processes/validate",
        "get /spaces/{space_id}/process/available",
        "get /spaces/{space_id}/process",
        "post /spaces/{space_id}/process",
        "put /spaces/{space_id}/process/draft",
        "post /spaces/{space_id}/process/apply/preview",
        "post /spaces/{space_id}/process/apply",
        "put /spaces/{space_id}/process/roles",
        "post /spaces/{space_id}/process/actions",
        "post /spaces/{space_id}/process/activities/{activity_key}/page",
        "get /spaces/{space_id}/process-assistant",
        "post /spaces/{space_id}/process-assistant/conversations",
        "get /spaces/{space_id}/wiki/availability",
        "get /spaces/{space_id}/wiki/search",
        "post /spaces/{space_id}/wiki/format",
        "post /spaces/{space_id}/wiki/import",
        "get /spaces/{space_id}/wiki/pages",
        "post /spaces/{space_id}/wiki/pages",
        "get /spaces/{space_id}/wiki/pages/{page_id}",
        "delete /spaces/{space_id}/wiki/pages/{page_id}",
        "patch /spaces/{space_id}/wiki/pages/{page_id}",
        "put /spaces/{space_id}/wiki/pages/{page_id}/content",
        "get /spaces/{space_id}/wiki/pages/{page_id}/revisions",
        "post /spaces/{space_id}/wiki/pages/{page_id}/revisions/{revision_id}/restore",
        "get /spaces/{space_id}/wiki/proposals",
        "post /spaces/{space_id}/wiki/proposals/edit",
        "post /spaces/{space_id}/wiki/proposals/file",
        "post /spaces/{space_id}/wiki/proposals/page",
        "get /spaces/{space_id}/wiki/proposals/{proposal_id}",
        "delete /spaces/{space_id}/wiki/proposals/{proposal_id}",
        "post /spaces/{space_id}/wiki/proposals/{proposal_id}/accept",
        "post /spaces/{space_id}/wiki/proposals/{proposal_id}/submit",
        "get /spaces/{space_id}/wiki/revisions/{revision_id}/{part}",
        "get /spaces/{space_id}/wiki/rules",
        "put /spaces/{space_id}/wiki/rules",
        "get /organizations/{organization_id}/supervision",
        "get /organizations/{organization_id}/supervision/teams/{team_id}",
        "get /organizations/{organization_id}/knowledge-base-services",
        "post /organizations/{organization_id}/knowledge-base-services",
        "put /organizations/{organization_id}/knowledge-base-services/{runtime_id}",
        "post /knowledge-base-definitions/publish",
        "get /spaces/{space_id}/knowledge-base-definitions",
        "get /spaces/{space_id}/knowledge-bases",
        "post /spaces/{space_id}/knowledge-bases",
        "patch /knowledge-bases/{id}",
        "post /knowledge-bases/{id}/runs",
        "get /knowledge-bases/{id}/runs",
        "get /knowledge-bases/worker",
        "get /knowledge-base-runs/{id}",
        "post /knowledge-base-runs/{id}/claim",
        "post /knowledge-base-runs/{id}/complete",
        "post /knowledge-base-runs/{id}/documents",
        "get /knowledge-base-runs/{id}/documents",
        "delete /knowledge-base-runs/{id}/documents",
        "get /knowledge-base-runs/{id}/documents/tasks/{task}",
        "post /agents/execute/stream",
        "get /agents/sessions/{session_id}/messages",
        "delete /organizations/{organization_id}/conversation-traces/captures",
        "delete /spaces/{space_id}/sessions/{session_id}/trace-consent",
        "get /admin/conversation-traces/{session_id}/history-access",
        "get /admin/conversation-traces/{session_id}/http-access",
        "get /admin/conversation-traces/{session_id}/model-access",
        "get /admin/conversation-traces/{session_id}/masked-access",
        "get /admin/conversation-traces/{session_id}/sse-access",
        "get /admin/conversation-traces/{session_id}/sse-header-access",
        "get /admin/conversation-traces/{session_id}/tool-access",
        "get /capability-preparations/{id}/text-admission",
        "get /organizations/{organization_id}/conversation-traces",
        "get /organizations/{organization_id}/conversation-traces/settings",
        "get /organizations/{organization_id}/conversation-traces/teams",
        "get /organizations/{organization_id}/conversation-traces/{session_id}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/failures",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/history/{exchange_id}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/http/{exchange_id}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/http/{exchange_id}/{ref}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/masked/{exchange_id}/{kind}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/model/{exchange_id}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/model/{exchange_id}/{ref}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/spans/{exchange_id}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/sse-frames/{exchange_id}/{ref}/{page}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/sse-headers/{exchange_id}/{ref}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/sse-index/{exchange_id}/{ref}/{page}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/sse/{exchange_id}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/sse/{exchange_id}/{ref}/{index}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/tool/{exchange_id}",
        "get /organizations/{organization_id}/conversation-traces/{session_id}/tool/{exchange_id}/{ref}",
        "get /spaces/{space_id}/sessions/{session_id}/trace-consent",
        "get /spaces/{space_id}/sessions/{session_id}/trace-incident/{error_ref}",
        "get /spaces/{space_id}/word-template-library",
        "post /internal/runtimes/{runtime_id}/conversation-traces/admit",
        "post /internal/runtimes/{runtime_id}/conversation-traces/cleanup",
        "post /internal/runtimes/{runtime_id}/conversation-traces/owner-hidden",
        "post /internal/runtimes/{runtime_id}/conversation-traces/{capture_id}/reserve",
        "post /organizations/{organization_id}/conversation-traces/delete",
        "post /organizations/{organization_id}/conversation-traces/export",
        "put /internal/runtimes/{runtime_id}/conversation-traces/cleanup/{work_id}",
        "put /internal/runtimes/{runtime_id}/conversation-traces/reconcile/{segment_id}",
        "put /internal/runtimes/{runtime_id}/conversation-traces/{capture_id}",
        "put /internal/runtimes/{runtime_id}/conversation-traces/{capture_id}/publications/{publication_id}",
        "put /organizations/{organization_id}/conversation-traces/settings",
        "put /organizations/{organization_id}/conversation-traces/{session_id}/consent",
        "put /spaces/{space_id}/sessions/{session_id}/trace-consent",
        "put /spaces/{space_id}/sessions/{session_id}/trace-incident/{error_ref}",
        "put /spaces/{space_id}/sessions/{session_id}/trace-stop/{segment_id}",
        "put /spaces/{space_id}/word-template-library",
        "put /spaces/{space_id}/word-template-library/uploads",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    assert_eq!(actual, expected);
    // Errors use ErrorBody JSON; wiki edit conflicts also carry the current revision.
    // Any route with parameters or a body declares the extractors' 422.
    for (path, item) in api["paths"].as_object().unwrap() {
        for (method, operation) in item.as_object().unwrap() {
            for (status, response) in operation["responses"].as_object().unwrap() {
                if status.starts_with('4') || status.starts_with('5') {
                    let content = response["content"].as_object().unwrap();
                    assert_eq!(
                        content.keys().collect::<Vec<_>>(),
                        ["application/json"],
                        "{method} {path} {status}"
                    );
                    let wiki_conflict = status == "409"
                        && matches!(
                            operation["operationId"].as_str(),
                            Some(
                                "write_wiki_page"
                                    | "write_wiki_rules"
                                    | "restore_wiki_revision"
                                    | "propose_wiki_edit"
                                    | "submit_wiki_proposal"
                                    | "accept_wiki_proposal"
                            )
                        );
                    assert_eq!(
                        content["application/json"]["schema"]["$ref"],
                        if wiki_conflict {
                            "#/components/schemas/WikiConflict"
                        } else {
                            "#/components/schemas/ErrorBody"
                        },
                        "{method} {path} {status}"
                    );
                }
            }
            let inputs = operation["parameters"]
                .as_array()
                .is_some_and(|p| !p.is_empty())
                || operation["requestBody"].is_object();
            if inputs {
                assert!(operation["responses"]["422"].is_object(), "{method} {path}");
            }
        }
    }
    assert_eq!(api["security"], json!([{"bearer": []}]));
    assert_eq!(
        api["components"]["securitySchemes"]["bearer"],
        json!({"type":"http","scheme":"bearer"})
    );
}

#[test]
fn mcp_oauth_contract_keeps_browser_and_private_payloads_distinct() {
    let api = schema();
    let models = &api["components"]["schemas"];
    let oauth = models["McpAuthentication"]["oneOf"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["properties"]["kind"]["enum"] == json!(["oauth"]))
        .unwrap();
    assert_eq!(oauth["properties"]["scopes"]["type"], "array");
    assert_eq!(oauth["properties"]["scopes"]["items"]["type"], "string");
    assert!(
        !oauth["required"]
            .as_array()
            .unwrap()
            .contains(&json!("scopes"))
    );
    assert_eq!(
        oauth["properties"]["credential_binding"]["type"],
        json!(["string", "null"])
    );
    let auth = json!({"kind":"oauth","flow":"authorization_code","issuer":"https://issuer.example","client_id":"public"});
    let parsed: control_plane::mcp_connections::McpAuthentication =
        serde_json::from_value(auth.clone()).unwrap();
    assert_eq!(serde_json::to_value(parsed).unwrap()["scopes"], json!([]));
    let mut invalid = auth;
    invalid["scopes"] = Value::Null;
    assert!(
        serde_json::from_value::<control_plane::mcp_connections::McpAuthentication>(invalid)
            .is_err()
    );
    assert_eq!(models["McpOAuthStart"]["required"], json!(["return_path"]));
    assert_eq!(models["McpOAuthStart"]["additionalProperties"], false);
    assert_eq!(
        models["CredentialRequest"]["required"],
        json!(["grant_id", "configuration_id"])
    );
    assert_eq!(
        models["CredentialRequest"]["properties"]["rejected_access_token"]["type"],
        json!(["string", "null"])
    );
    for name in ["McpOAuthConnection", "McpOAuthRedirect"] {
        let properties = models[name]["properties"].as_object().unwrap();
        for private in [
            "access_token",
            "refresh_token",
            "id_token",
            "grant_id",
            "configuration_id",
        ] {
            assert!(
                !properties.contains_key(private),
                "{name} exposes {private}"
            );
        }
    }
    let callback = &api["paths"]["/control-plane/v1/mcp-oauth/callback"]["get"];
    let params = callback["parameters"].as_array().unwrap();
    assert_eq!(params.len(), 6);
    for param in params {
        assert_eq!(param["in"], "query");
        assert_eq!(param["required"], param["name"] == "state");
    }
    assert!(callback["responses"].get("401").is_none());
    assert_eq!(
        callback["responses"]["400"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/ErrorBody"
    );
}

#[test]
fn schemas_preserve_serialized_roles_nullable_fields_and_flattening() {
    let api = schema();
    let schemas = &api["components"]["schemas"];
    assert_eq!(schemas["PlatformRole"]["enum"], json!(PlatformRole::ALL));
    assert_eq!(
        schemas["Role"]["enum"],
        json!([
            Role::Member,
            Role::Editor,
            Role::Owner,
            Role::Analyst,
            Role::OrganizationAdmin,
            Role::OrganizationObserver,
        ])
    );
    assert_eq!(
        schemas["SpaceKind"]["enum"],
        json!([
            SpaceKind::Organization,
            SpaceKind::Team,
            SpaceKind::Project,
            SpaceKind::Personal
        ])
    );
    let space = Space {
        id: Uuid::nil(),
        kind: SpaceKind::Organization,
        name: "Demo".into(),
        description: None,
        parent_id: None,
        personal_owner: None,
        path: vec![Uuid::nil()],
        organization: Uuid::nil(),
    };
    let wire = serde_json::to_value(space).unwrap();
    let required: BTreeSet<_> = schemas["Space"]["required"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap())
        .collect();
    assert_eq!(
        required,
        wire.as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect()
    );
    for name in ["parent_id", "personal_owner"] {
        assert!(wire[name].is_null());
        assert!(
            schemas["Space"]["properties"][name]["type"]
                .as_array()
                .unwrap()
                .contains(&json!("null"))
        );
    }
    assert_eq!(
        schemas["MySpace"]["allOf"][0]["$ref"],
        "#/components/schemas/Space"
    );
    assert!(
        schemas["MySpace"]["allOf"][1]["properties"]
            .get("roles")
            .is_some()
    );
}

#[test]
fn upload_and_empty_responses_match_the_http_contract() {
    let api = schema();
    let import = &api["paths"]["/control-plane/v1/import-export/import"]["post"];
    assert_eq!(import["requestBody"]["required"], true);
    assert_eq!(
        import["requestBody"]["content"]["multipart/form-data"]["schema"]["$ref"],
        "#/components/schemas/ProvisioningUpload"
    );
    assert_eq!(
        api["components"]["schemas"]["ProvisioningUpload"]["properties"]["file"],
        json!({"type":"string","format":"binary"})
    );
    assert_eq!(
        api["components"]["schemas"]["ProvisioningUpload"]["required"],
        json!(["file"])
    );
    assert_eq!(
        import["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/Report"
    );
    assert!(import["responses"].get("202").is_none());
    for status in ["400", "401", "403", "409", "413", "422", "500", "503"] {
        assert_eq!(
            import["responses"][status]["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/ErrorBody"
        );
    }
    assert_eq!(
        api["paths"]["/control-plane/v1/users/{user}/platform-roles/{role}"]["delete"]["responses"]
            ["404"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/ErrorBody"
    );
    for item in api["paths"].as_object().unwrap().values() {
        for operation in item.as_object().unwrap().values() {
            for status in ["202", "204"] {
                if let Some(response) = operation["responses"].get(status) {
                    if status == "202"
                        && matches!(
                            operation["operationId"].as_str(),
                            Some(
                                "delete_space"
                                    | "delete_document"
                                    | "delete_folder"
                                    | "delete_session"
                                    | "delete_attachment"
                            )
                        )
                    {
                        assert_eq!(
                            response["content"]["application/json"]["schema"]["$ref"],
                            "#/components/schemas/Receipt"
                        );
                    } else if status == "202"
                        && operation["operationId"] == "start_knowledge_base_run"
                    {
                        assert_eq!(
                            response["content"]["application/json"]["schema"]["$ref"],
                            "#/components/schemas/KnowledgeBaseRun"
                        );
                    } else if status == "202" && operation["operationId"] == "create_session_fork" {
                        assert_eq!(
                            response["content"]["application/json"]["schema"]["$ref"],
                            "#/components/schemas/SessionDetails"
                        );
                    } else if status == "202"
                        && matches!(
                            operation["operationId"].as_str(),
                            Some(
                                "remember_agent_memory_note"
                                    | "edit_agent_memory_note"
                                    | "forget_agent_memory_note"
                            )
                        )
                    {
                        assert_eq!(
                            response["content"]["application/json"]["schema"]["$ref"],
                            "#/components/schemas/AgentMemoryProposal"
                        );
                    } else if status == "202"
                        && operation["operationId"] == "upload_knowledge_base_document"
                    {
                        assert_eq!(
                            response["content"]["application/json"]["schema"]["$ref"],
                            "#/components/schemas/KnowledgeBaseDocumentReceipt"
                        );
                    } else {
                        assert!(
                            response.get("content").is_none(),
                            "{} {status}",
                            operation["operationId"]
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn role_names_are_exact_and_unaliased() {
    let schema = schema();
    assert_eq!(
        schema["components"]["schemas"]["PlatformRole"]["enum"],
        json!([
            "platform_admin",
            "platform_observer",
            "feature_manager",
            "prompt_editor"
        ])
    );
    assert!(
        schema["components"]["schemas"]["Role"]["enum"]
            .as_array()
            .unwrap()
            .contains(&json!("organization_admin"))
    );
    for name in [
        "platform_admin",
        "platform_observer",
        "feature_manager",
        "prompt_editor",
    ] {
        assert_eq!(PlatformRole::parse(name).unwrap().relation(), name);
    }
    for refused in [
        "admin",
        "observer",
        "owner",
        "platform_owner",
        "team_manager",
    ] {
        assert!(PlatformRole::parse(refused).is_none());
    }
    assert!(Role::parse("admin").is_none());
    assert_eq!(
        Role::parse("organization_admin").map(Role::as_str),
        Some("organization_admin")
    );
}

#[test]
fn document_deletion_is_exposed_without_legacy_metadata_and_ingest_routes() {
    let api = schema();
    let paths = &api["paths"];
    assert!(paths.get("/control-plane/v1/documents").is_none());
    assert!(
        paths
            .get("/control-plane/v1/documents/{id}/ingest")
            .is_none()
    );
    let document = paths["/control-plane/v1/documents/{id}"]
        .as_object()
        .unwrap();
    assert_eq!(
        document.keys().map(String::as_str).collect::<Vec<_>>(),
        // An editor renames a document in place; metadata stays read-only otherwise.
        ["delete", "patch"]
    );
    for status in ["200", "202"] {
        assert_eq!(
            document["delete"]["responses"][status]["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/Receipt"
        );
    }
    for name in ["CreateDocument", "CreatedDocument", "IngestRequest"] {
        assert!(api["components"]["schemas"].get(name).is_none());
    }
}

#[test]
fn directory_contract_resolves_order_enum_and_metadata() {
    let api = schema();
    let schemas = &api["components"]["schemas"];
    assert!(
        api["paths"]
            .get("/control-plane/v1/spaces/{id}/folders")
            .is_none()
    );
    for removed in [
        "FolderDirectory",
        "FolderPage",
        "FolderOrder",
        "FolderQuery",
    ] {
        assert!(schemas.get(removed).is_none());
    }
    assert_eq!(
        schemas["EntryOrder"]["enum"],
        json!([
            "name_asc",
            "name_desc",
            "created_asc",
            "created_desc",
            "size_asc",
            "size_desc"
        ])
    );
    assert_eq!(
        schemas["Folder"]["properties"]["created_at"]["format"],
        "date-time"
    );
    assert_eq!(
        schemas["Directory"]["properties"]["can_write"]["type"],
        "boolean"
    );
    for field in [
        "items",
        "ancestors",
        "total",
        "offset",
        "limit",
        "processing",
    ] {
        assert!(
            schemas["Directory"]["required"]
                .as_array()
                .unwrap()
                .contains(&json!(field))
        );
    }
}

#[test]
fn configuration_schema_is_generated_offline_and_matches_the_chart_input() {
    let output = Command::new(env!("CARGO_BIN_EXE_control-plane"))
        .arg("generate-config-schema")
        .env("CONFIG_FILE", "/does/not/exist")
        .env("ENV_FILE", "/does/not/exist")
        .output()
        .unwrap();
    assert!(output.status.success());
    let actual: Value = serde_json::from_slice(&output.stdout).unwrap();
    let committed: Value =
        serde_json::from_str(include_str!("../config/schema/configuration.schema.json")).unwrap();
    assert_eq!(actual, committed);
    let storage = &actual["$defs"]["StorageConfig"]["properties"];
    assert!(storage.get("history").is_none());
    assert_eq!(storage["postgres"]["$ref"], "#/$defs/PostgresConfig");
    assert_eq!(
        actual["$defs"]["LifecycleConfig"]["properties"]["sweep_interval"]["type"],
        "string"
    );
    assert_eq!(
        actual["$defs"]["LifecycleConfig"]["properties"]["sweep_interval"]["default"],
        "PT10M"
    );
}

#[test]
fn schema_initialization_requires_only_database_url_and_redacts_errors() {
    for url in [None, Some("invalid://private-password@invalid")] {
        let mut command = Command::new(env!("CARGO_BIN_EXE_control-plane"));
        command
            .arg("initialize-schema")
            .env("CONFIG_FILE", "/nonexistent/manager-configuration")
            .env("ENV_FILE", "/nonexistent/manager-env")
            .env_remove("DATABASE_URL");
        if let Some(url) = url {
            command.env("DATABASE_URL", url);
        }
        let output = command.output().unwrap();
        assert!(!output.status.success());
        // A fatal error is one structured event on stdout, never stray stderr.
        assert!(output.stderr.is_empty());
        let error = String::from_utf8_lossy(&output.stdout);
        assert!(
            error.contains(if url.is_none() {
                "DATABASE_URL is required"
            } else {
                "schema initialization database connection failed"
            }),
            "{error}"
        );
        assert!(!error.contains("private-password"));
        assert!(!error.contains("/nonexistent"));
    }
}

#[test]
fn document_receipts_and_lifecycle_receipts_have_distinct_generated_contracts() {
    let api = schema();
    for (path, method) in [
        ("/folders/{id}/documents/preflight", "post"),
        ("/spaces/{id}/entries", "get"),
        ("/spaces/{id}/storage", "get"),
        ("/spaces/{id}/document-uploads", "get"),
        ("/document-uploads/{id}", "get"),
        ("/documents/{id}/content", "get"),
    ] {
        // Ambiguous canonical organization context is an explicit conflict.
        assert!(
            api["paths"][format!("/control-plane/v1{path}")][method]["responses"]
                .get("409")
                .is_some()
        );
    }
    let upload = &api["paths"]["/control-plane/v1/folders/{id}/documents"]["post"];
    assert_eq!(
        upload["responses"]["201"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/UploadReceipt"
    );
    let schemas = &api["components"]["schemas"];
    assert!(schemas["UploadReceipt"]["properties"]["request_key"].is_object());
    assert!(schemas["Receipt"]["properties"]["target_id"].is_object());
    let file = &schemas["FileUpload"]["properties"]["file"];
    assert_eq!(
        (&file["type"], &file["format"]),
        (&json!("string"), &json!("binary"))
    );
    assert!(
        schemas["EntryOrder"]["enum"]
            .as_array()
            .unwrap()
            .contains(&json!("size_desc"))
    );
    for status in [
        "400", "401", "403", "404", "408", "409", "413", "422", "429", "503",
    ] {
        assert_eq!(
            upload["responses"][status]["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/ErrorBody"
        );
    }
}

#[test]
fn instance_operations_and_nullable_patch_match_the_wire_contract() {
    use control_plane::agent_instances::{
        CreateAgentInstanceRequest, http::UpdateAgentInstanceRequest,
    };
    let api = schema();
    let schemas = &api["components"]["schemas"];
    let collection = "/control-plane/v1/spaces/{space_id}/agent-instances";
    let instance = format!("{collection}/{{agent_instance_id}}");
    let templates = "/control-plane/v1/spaces/{space_id}/agent-templates";
    for (path, method, status, response) in [
        (templates, "get", "200", "AgentTemplateSummary"),
        (collection, "post", "201", "ManagedAgentInstanceSummary"),
        (collection, "get", "200", "AgentInstancePage"),
        (&instance, "get", "200", "ManagedAgentInstanceSummary"),
        (&instance, "patch", "200", "ManagedAgentInstanceSummary"),
        (&instance, "delete", "204", ""),
    ] {
        let op = &api["paths"][path][method];
        assert!(op.is_object(), "{method} {path}");
        for error in ["400", "401", "403", "404", "409", "422", "500", "503"] {
            assert_eq!(
                op["responses"][error]["content"]["application/json"]["schema"]["$ref"],
                "#/components/schemas/ErrorBody",
                "{method} {path} {error}"
            );
        }
        let success = &op["responses"][status];
        if status == "204" {
            assert!(success.get("content").is_none());
        } else {
            let body = &success["content"]["application/json"]["schema"];
            let body = if method == "get" && path == templates {
                assert_eq!(body["type"], "array");
                &body["items"]
            } else {
                body
            };
            assert_eq!(body["$ref"], format!("#/components/schemas/{response}"));
        }
    }
    for (method, name) in [
        ("post", "CreateAgentInstanceRequest"),
        ("patch", "UpdateAgentInstanceRequest"),
    ] {
        let path = if method == "post" {
            collection
        } else {
            &instance
        };
        assert_eq!(
            api["paths"][path][method]["requestBody"]["content"]["application/json"]["schema"]["$ref"],
            format!("#/components/schemas/{name}")
        );
        assert_eq!(schemas[name]["additionalProperties"], false);
    }
    let create = schemas["CreateAgentInstanceRequest"]["required"]
        .as_array()
        .unwrap();
    assert_eq!(
        create,
        json!(["template_id", "display_name", "usage_statement"])
            .as_array()
            .unwrap()
    );
    let patch = &schemas["UpdateAgentInstanceRequest"];
    assert!(patch["required"].as_array().is_none_or(Vec::is_empty));
    fn nullable(value: &Value) -> bool {
        value["type"]
            .as_array()
            .is_some_and(|types| types.contains(&json!("null")))
            || value["type"] == "null"
            || ["oneOf", "anyOf"].iter().any(|k| {
                value[k]
                    .as_array()
                    .is_some_and(|variants| variants.iter().any(nullable))
            })
    }
    for (name, property) in patch["properties"].as_object().unwrap() {
        assert!(nullable(property), "{name}: {property}");
    }
    let logical_name = &schemas["CreateAgentInstanceRequest"]["properties"]["logical_name"];
    assert!(nullable(logical_name));
    assert_eq!(logical_name["pattern"], "^[a-z0-9_-]{1,64}$");
    assert!(!nullable(
        &schemas["ManagedAgentInstanceSummary"]["properties"]["logical_name"]
    ));
    let mut body = json!({"template_id":uuid::Uuid::new_v4(),"display_name":"Équipe 東京","usage_statement":"Help"});
    let omitted: CreateAgentInstanceRequest = serde_json::from_value(body.clone()).unwrap();
    assert!(omitted.logical_name.is_none());
    body["logical_name"] = Value::Null;
    let null: CreateAgentInstanceRequest = serde_json::from_value(body.clone()).unwrap();
    assert!(null.logical_name.is_none());
    body["logical_name"] = json!("integration-reference");
    let explicit: CreateAgentInstanceRequest = serde_json::from_value(body).unwrap();
    assert_eq!(
        explicit.logical_name.as_deref(),
        Some("integration-reference")
    );
    assert_eq!(
        schemas["AgentInstanceStatus"]["enum"],
        json!(["enabled", "disabled"])
    );
    let omitted: UpdateAgentInstanceRequest = serde_json::from_value(json!({})).unwrap();
    assert!(omitted.tuning_field_values.is_none());
    assert!(omitted.capability_ids.is_none());
    let cleared: UpdateAgentInstanceRequest = serde_json::from_value(
        json!({"tuning_field_values":null,"capability_ids":null,"capability_config_values":null}),
    )
    .unwrap();
    assert!(matches!(cleared.tuning_field_values, Some(None)));
    assert!(matches!(cleared.capability_ids, Some(None)));
    assert!(matches!(cleared.capability_config_values, Some(None)));
    for schema in [
        "CreateAgentInstanceRequest",
        "UpdateAgentInstanceRequest",
        "ManagedAgentInstanceSummary",
    ] {
        assert!(
            schemas[schema]["properties"]
                .get("recommended_chat_profile_id")
                .is_none()
        );
    }
    for schema in ["RuntimeModels", "PreparationModels"] {
        assert!(
            schemas[schema]["properties"]
                .get("legacy_profile_id")
                .is_none()
        );
        assert!(
            schemas[schema]["properties"]
                .get("requires_reselection")
                .is_none()
        );
    }
    assert!(
        serde_json::from_value::<UpdateAgentInstanceRequest>(
            json!({"recommended_chat_profile_id":null})
        )
        .is_err()
    );
    let empty: UpdateAgentInstanceRequest =
        serde_json::from_value(json!({"tuning_field_values":{},"capability_ids":[]})).unwrap();
    assert!(empty.tuning_field_values.unwrap().unwrap().is_empty());
    assert!(empty.capability_ids.unwrap().unwrap().is_empty());
}

#[test]
fn prompt_operations_preserve_strict_requests_and_flattened_responses() {
    let api = schema();
    let schemas = &api["components"]["schemas"];
    let collection = "/control-plane/v1/spaces/{space_id}/prompts";
    let item = format!("{collection}/{{prompt_id}}");
    for (path, method, status, response) in [
        (collection, "get", "200", "PromptPage"),
        (collection, "post", "201", "Prompt"),
        (item.as_str(), "get", "200", "Prompt"),
        (item.as_str(), "patch", "200", "Prompt"),
        (item.as_str(), "delete", "204", ""),
    ] {
        let op = &api["paths"][path][method];
        let success = &op["responses"][status];
        assert!(success.is_object(), "{method} {path}");
        if status == "204" {
            assert!(success.get("content").is_none());
        } else {
            assert_eq!(
                success["content"]["application/json"]["schema"]["$ref"],
                format!("#/components/schemas/{response}")
            );
        }
    }
    for (path, method, name, fields) in [
        (
            collection,
            "post",
            "CreatePromptRequest",
            vec![
                "category_id",
                "description",
                "display_name",
                "logical_name",
                "tags",
                "text",
            ],
        ),
        (
            item.as_str(),
            "patch",
            "UpdatePromptRequest",
            vec![
                "category_id",
                "description",
                "discoverable",
                "display_name",
                "tags",
                "text",
            ],
        ),
    ] {
        assert_eq!(
            api["paths"][path][method]["requestBody"]["content"]["application/json"]["schema"]["$ref"],
            format!("#/components/schemas/{name}")
        );
        assert_eq!(schemas[name]["additionalProperties"], false);
        assert_eq!(schemas[name]["properties"]["description"]["maxLength"], 500);
        assert_eq!(
            schemas[name]["properties"]
                .as_object()
                .unwrap()
                .keys()
                .map(String::as_str)
                .collect::<BTreeSet<_>>(),
            fields.into_iter().collect()
        );
    }
    assert_eq!(
        schemas["CreatePromptRequest"]["required"],
        json!(["logical_name", "display_name", "text"])
    );
    assert!(
        schemas["UpdatePromptRequest"]["required"]
            .as_array()
            .is_none_or(Vec::is_empty)
    );
    for field in ["display_name", "description", "text"] {
        assert!(
            schemas["UpdatePromptRequest"]["properties"][field]["type"]
                .as_array()
                .unwrap()
                .contains(&json!("null")),
            "{field}"
        );
    }
    for (name, field) in [
        ("PromptMetadata", "description"),
        ("PromptPage", "next_cursor"),
    ] {
        assert!(
            schemas[name]["required"]
                .as_array()
                .unwrap()
                .contains(&json!(field))
        );
        assert_eq!(
            schemas[name]["properties"][field]["type"],
            json!(["string", "null"])
        );
    }
    assert_eq!(
        schemas["PromptPage"]["properties"]["items"]["maxItems"],
        100
    );
    assert_eq!(
        schemas["PromptPage"]["properties"]["items"]["items"]["$ref"],
        "#/components/schemas/PromptSummary"
    );
    for (name, field) in [("Prompt", "text"), ("PromptSummary", "text_preview")] {
        let parts = schemas[name]["allOf"].as_array().unwrap();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0]["$ref"], "#/components/schemas/PromptMetadata");
        assert_eq!(
            parts[1]["properties"]
                .as_object()
                .unwrap()
                .keys()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            ["is_favorite", field]
        );
        assert_eq!(parts[1]["required"], json!([field, "is_favorite"]));
        if field == "text_preview" {
            assert_eq!(parts[1]["properties"][field]["maxLength"], 240);
        }
    }
}

#[test]
fn marketplace_contract_has_typed_snapshots_and_no_direct_publication() {
    let api = schema();
    let schemas = &api["components"]["schemas"];
    assert!(
        schemas["PromptMetadata"]["properties"]
            .get("published_in")
            .is_none()
    );
    assert_eq!(
        schemas["SubmitProposalRequest"]["additionalProperties"],
        false
    );
    assert_eq!(
        schemas["MarketplacePackage"]["oneOf"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    for name in ["MarketplaceEntryPage", "ProposalPage", "ProposalSpacePage"] {
        assert_eq!(schemas[name]["properties"]["items"]["maxItems"], 100);
    }
    for path in api["paths"].as_object().unwrap().keys() {
        assert!(!path.contains("published-prompts"));
        if path.contains("/publications/") {
            assert_eq!(
                path,
                "/control-plane/v1/internal/runtimes/{runtime_id}/conversation-traces/{capture_id}/publications/{publication_id}"
            );
        }
    }
}

#[test]
fn usage_report_identifies_a_bounded_set_of_catalogue_offers() {
    let api = schema();
    let usage = &api["components"]["schemas"]["UsageReport"];
    let required = usage["required"].as_array().unwrap();
    for field in ["occurred_at", "models"] {
        assert!(required.contains(&json!(field)), "{field}");
    }
    assert_eq!(usage["additionalProperties"], false);
    assert_eq!(usage["properties"]["models"]["minItems"], 1);
    assert_eq!(usage["properties"]["models"]["maxItems"], 8);
    assert_eq!(
        usage["properties"]["models"]["items"]["$ref"],
        "#/components/schemas/ModelUsage"
    );
    let model = &api["components"]["schemas"]["ModelUsage"];
    let required = model["required"].as_array().unwrap();
    assert_eq!(model["additionalProperties"], false);
    for field in ["model_source_id", "upstream_model_id"] {
        assert!(required.contains(&json!(field)), "{field}");
        assert_eq!(model["properties"][field]["type"], "string");
        assert!(usage["properties"].get(field).is_none());
    }
    assert!(usage["properties"].get("model").is_none());
    assert_eq!(
        model["properties"]["model_source_id"]["pattern"],
        "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$"
    );
    assert_eq!(model["properties"]["upstream_model_id"]["minLength"], 1);
    assert_eq!(model["properties"]["upstream_model_id"]["maxLength"], 256);
    for field in [
        "input_tokens",
        "output_tokens",
        "cache_read_tokens",
        "cache_creation_tokens",
    ] {
        assert!(required.contains(&json!(field)), "{field}");
        assert_eq!(model["properties"][field]["minimum"], 0);
        assert!(usage["properties"].get(field).is_none());
    }
    let operation = &api["paths"]["/control-plane/v1/spaces/{space_id}/sessions/{session_id}/exchanges/{exchange_id}/usage"]
        ["post"];
    assert_eq!(
        operation["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/UsageReport"
    );
    assert!(
        operation["parameters"]
            .as_array()
            .unwrap()
            .iter()
            .all(|parameter| parameter["in"] != "query")
    );
    let key = operation["parameters"]
        .as_array()
        .unwrap()
        .iter()
        .find(|parameter| parameter["name"] == "Idempotency-Key")
        .unwrap();
    assert_eq!(key["in"], "header");
    assert_eq!(key["required"], true);
    assert_eq!(key["schema"]["format"], "uuid");
    for status in ["204", "409", "422"] {
        assert!(operation["responses"].get(status).is_some(), "{status}");
    }
}

#[test]
fn folder_deletion_exposes_an_optional_empty_only_precondition() {
    let api = schema();
    let responses = &api["paths"]["/control-plane/v1/folders/{id}"]["delete"]["responses"];
    for status in ["200", "202"] {
        assert_eq!(
            responses[status]["content"]["application/json"]["schema"]["$ref"],
            "#/components/schemas/Receipt"
        );
    }
    assert!(responses.get("204").is_none());
    let parameters = api["paths"]["/control-plane/v1/folders/{id}"]["delete"]["parameters"]
        .as_array()
        .unwrap();
    let empty = parameters
        .iter()
        .find(|parameter| parameter["name"] == "empty_only")
        .unwrap();
    assert_eq!(empty["in"], "query");
    assert_eq!(empty["required"], false);
    assert_eq!(empty["schema"]["type"], "boolean");
}

#[test]
fn team_description_contract_uses_the_space_model() {
    let api = schema();
    let route = &api["paths"]["/control-plane/v1/spaces/{id}"]["patch"];
    assert_eq!(route["operationId"], "update_team_parameters");
    assert_eq!(
        route["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/Space"
    );
    assert_eq!(
        api["components"]["schemas"]["TeamParameters"]["properties"]["description"]["maxLength"],
        500
    );
    assert!(
        api["components"]["schemas"]["Space"]["properties"]
            .get("description_is_placeholder")
            .is_none()
    );
}

#[test]
fn team_settings_wire_contracts_keep_binary_avatars_and_atomic_removal() {
    let api = schema();
    let paths = &api["paths"];
    let avatar = &paths["/control-plane/v1/spaces/{id}/avatar"];
    assert!(
        avatar["get"]["responses"]["200"]["content"]
            .get("image/png")
            .is_some()
    );
    assert!(
        avatar["put"]["requestBody"]["content"]
            .get("multipart/form-data")
            .is_some()
    );
    assert_eq!(
        paths["/control-plane/v1/spaces/{id}/members/{user}"]["delete"]["operationId"],
        "remove_space_member"
    );
    for path in [
        "/control-plane/v1/spaces/{id}/members",
        "/control-plane/v1/spaces/{id}/member-candidates",
    ] {
        assert!(
            paths[path]["get"]["parameters"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p["name"] == "search")
        );
    }
}

#[test]
fn team_activity_is_a_bounded_read_without_legacy_mutations() {
    let api = schema();
    let route = &api["paths"]["/control-plane/v1/spaces/{id}/document-activity"];
    assert_eq!(route.as_object().unwrap().len(), 1);
    assert_eq!(route["get"]["operationId"], "team_document_activity");
    for status in ["401", "403", "404", "422", "503"] {
        assert!(route["get"]["responses"].get(status).is_some());
    }
    let parameters = route["get"]["parameters"].as_array().unwrap();
    for name in ["before", "until", "kind", "status"] {
        assert!(parameters.iter().any(|p| p["name"] == name));
    }
}

#[test]
fn discovery_contract_summarizes_the_roster_without_embedding_content_or_members() {
    let api = schema();
    let properties = api["components"]["schemas"]["DiscoverableTeam"]["properties"]
        .as_object()
        .unwrap();
    assert_eq!(
        properties
            .keys()
            .map(String::as_str)
            .collect::<BTreeSet<_>>(),
        [
            "id",
            "name",
            "description",
            "visibility",
            "joining_mode",
            "is_member",
            "can_join",
            "member_count",
            "owner_count",
            "owners"
        ]
        .into_iter()
        .collect()
    );
    // A bounded owner sample: avatar subject and display name, nothing else.
    assert_eq!(
        properties["owners"]["items"]["$ref"],
        "#/components/schemas/SpaceOwner"
    );
    assert_eq!(properties["owners"]["maxItems"], 4);
    assert_eq!(
        api["components"]["schemas"]["SpaceOwner"]["properties"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect::<BTreeSet<_>>(),
        ["id", "display_name"].into_iter().collect()
    );
    let parameters = &api["components"]["schemas"]["TeamParameters"]["properties"];
    assert!(parameters.get("visibility").is_some());
    assert!(parameters.get("joining_mode").is_some());
}

#[test]
fn catalogue_tokens_are_write_only_and_metadata_edits_have_a_revision() {
    let api = schema();
    let components = &api["components"]["schemas"];
    for name in ["CreateModelCatalog", "UpdateModelCatalog"] {
        assert_eq!(components[name]["properties"]["token"]["writeOnly"], true);
    }
    for name in ["ModelInventory", "StoredModelOffer", "InferenceSelection"] {
        assert!(components[name]["properties"].get("token").is_none());
        assert!(
            components[name]["properties"]
                .get("encrypted_credential")
                .is_none()
        );
    }
    assert!(
        components["ReplaceModelComplements"]["required"]
            .as_array()
            .unwrap()
            .contains(&json!("expected_revision"))
    );
    assert_eq!(
        components["StoredModelOffer"]["properties"]["detected_metadata"]["$ref"],
        "#/components/schemas/ModelMetadata"
    );
    for field in ["api_root", "dialect", "wire"] {
        assert!(
            components["ModelInventory"]["properties"]
                .get(field)
                .is_some()
        );
    }
    for field in [
        "target",
        "expected_revision",
        "enabled",
        "team_scope",
        "personal_enabled",
        "team_ids",
    ] {
        assert!(
            components["ReplaceResourceActivation"]["required"]
                .as_array()
                .unwrap()
                .contains(&json!(field))
        );
    }
    assert_eq!(components["TeamScope"]["enum"], json!(["all", "selected"]));
}

#[test]
fn wiki_format_is_on_details_conflicts_and_preparation() {
    let api = schema();
    let schemas = &api["components"]["schemas"];
    for (path, method) in [
        ("/spaces/{space_id}/wiki/format", "post"),
        ("/spaces/{space_id}/wiki/pages", "post"),
        ("/spaces/{space_id}/wiki/pages/{page_id}", "get"),
        ("/spaces/{space_id}/wiki/pages/{page_id}/content", "put"),
        ("/spaces/{space_id}/wiki/proposals/page", "post"),
        ("/spaces/{space_id}/wiki/proposals/edit", "post"),
        (
            "/spaces/{space_id}/wiki/pages/{page_id}/revisions/{revision_id}/restore",
            "post",
        ),
        (
            "/spaces/{space_id}/wiki/proposals/{proposal_id}/submit",
            "post",
        ),
        (
            "/spaces/{space_id}/wiki/proposals/{proposal_id}/accept",
            "post",
        ),
    ] {
        assert_eq!(
            api["paths"][format!("/control-plane/v1{path}")][method]["responses"]["422"]["content"]
                ["application/json"]["schema"]["$ref"],
            "#/components/schemas/ErrorBody",
            "{method} {path}"
        );
    }
    for (name, field) in [
        ("WikiPageDetail", "format"),
        ("WikiConflict", "current_format"),
    ] {
        assert!(
            schemas[name]["properties"][field]
                .to_string()
                .contains("WikiFormat")
        );
    }
    assert!(
        schemas["WikiPageDetail"]["properties"]
            .get("format_error")
            .is_some()
    );
    for name in ["WikiPageSummary", "WikiRevisionSummary", "WikiProposal"] {
        assert!(schemas[name]["properties"].get("format").is_none());
    }
    assert!(
        schemas["WikiConflict"]["properties"]
            .get("current_kind")
            .is_none()
    );
    assert!(
        schemas["WikiConflict"]["properties"]
            .get("current_agent")
            .is_none()
    );
    assert_eq!(schemas["WikiTrust"]["enum"], json!(["unverified"]));
    for field in [
        "frontmatter_prefix",
        "body_md",
        "page_type",
        "sources",
        "freshness",
        "verified",
        "trust",
    ] {
        assert!(
            schemas["WikiFormat"]["properties"].get(field).is_some(),
            "{field}"
        );
    }
}

#[test]
fn wiki_preparation_reuses_format_with_optional_targeted_properties() {
    let api = schema();
    let route = &api["paths"]["/control-plane/v1/spaces/{space_id}/wiki/format"]["post"];
    assert_eq!(route["operationId"], "prepare_wiki_document");
    assert_eq!(
        route["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/WikiFormat"
    );
    assert_eq!(
        route["requestBody"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/PrepareWikiDocumentRequest"
    );
    let schemas = &api["components"]["schemas"];
    let request = &schemas["PrepareWikiDocumentRequest"];
    assert_eq!(request["required"], json!(["content_md"]));
    assert_eq!(request["additionalProperties"], false);
    assert_eq!(
        schemas["WikiPropertiesPatch"]["additionalProperties"],
        false
    );
    assert!(schemas["WikiPropertiesPatch"].get("required").is_none());
    assert_eq!(
        schemas["WikiPropertiesPatch"]["properties"]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["description", "page_type", "tags"]
    );
}

#[test]
fn wiki_search_contract_is_bounded_and_has_no_source_body() {
    let api = serde_json::to_value(control_plane::api::openapi()).unwrap();
    let route = &api["paths"]["/control-plane/v1/spaces/{space_id}/wiki/search"]["get"];
    assert_eq!(route["operationId"], "wiki_search");
    let parameters = route["parameters"].as_array().unwrap();
    for (name, min, max) in [("limit", 1, 20), ("offset", 0, 200)] {
        let parameter = parameters.iter().find(|p| p["name"] == name).unwrap();
        assert_eq!(parameter["schema"]["minimum"], min);
        assert_eq!(parameter["schema"]["maximum"], max);
    }
    let tag = parameters.iter().find(|p| p["name"] == "tag").unwrap();
    assert_eq!(tag["schema"]["maxLength"], 100);
    let schemas = &api["components"]["schemas"];
    let hit = schemas["WikiSearchHit"]["properties"].as_object().unwrap();
    assert_eq!(
        hit.keys().map(String::as_str).collect::<Vec<_>>(),
        [
            "description",
            "excerpt",
            "page_id",
            "page_type",
            "slug",
            "title"
        ]
    );
    assert!(
        schemas["WikiSearchResult"]["properties"]
            .get("next_offset")
            .is_some()
    );
    assert!(
        schemas["WikiSearchResult"]["properties"]
            .get("truncated")
            .is_some()
    );
}

#[test]
fn fork_file_copy_requires_exact_ids_and_publishes_typed_terminal_receipts() {
    let api = schema();
    let operation = &api["paths"]["/control-plane/v1/session-forks/{session_id}/files"]["post"];
    assert_eq!(operation["operationId"], "copy_session_fork_file");
    assert_eq!(
        operation["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/ForkFile"
    );
    let schemas = &api["components"]["schemas"];
    let request = &schemas["ForkFileRequest"];
    assert_eq!(request["additionalProperties"], false);
    for id in ["attempt_id", "source_document_id", "source_content_id"] {
        assert!(request["required"].as_array().unwrap().contains(&json!(id)));
        assert_eq!(request["properties"][id]["format"], "uuid");
    }
    assert_eq!(
        schemas["ForkFileStatus"]["enum"],
        json!(["copied", "unavailable"])
    );
    assert_eq!(
        schemas["RuntimeAttachment"]["properties"]["content_id"]["format"],
        "uuid"
    );
    assert!(
        schemas["RuntimeAttachment"]["required"]
            .as_array()
            .unwrap()
            .contains(&json!("content_id"))
    );
}

#[test]
fn fork_work_includes_required_readiness_without_a_nested_wire_object() {
    let api = schema();
    let operation = &api["paths"]["/control-plane/v1/session-forks/{session_id}/work"]["get"];
    assert_eq!(
        operation["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
        "#/components/schemas/ForkWork"
    );
    let schemas = &api["components"]["schemas"];
    let work = schemas["ForkWork"]["allOf"].as_array().unwrap();
    assert!(
        work.iter()
            .any(|part| part["$ref"] == "#/components/schemas/Readiness")
    );
    assert!(
        work.iter()
            .all(|part| part["properties"].get("files").is_none())
    );
    let readiness = &schemas["Readiness"];
    for field in ["files_ready", "files_error", "file_warnings"] {
        assert!(
            readiness["required"]
                .as_array()
                .unwrap()
                .contains(&json!(field))
        );
    }
    assert_eq!(readiness["properties"]["files_ready"]["type"], "boolean");
    assert_eq!(
        readiness["properties"]["files_error"]["type"],
        json!(["string", "null"])
    );
    assert_eq!(
        readiness["properties"]["file_warnings"]["items"]["type"],
        "string"
    );
}

#[test]
fn conversation_search_requires_exact_message_location_and_count() {
    let api = schema();
    let operation = &api["paths"]["/control-plane/v1/spaces/{space_id}/sessions/search"]["post"];
    assert_eq!(operation["operationId"], "search_sessions");
    let matched = &api["components"]["schemas"]["ConversationSearchMatch"];
    for (field, kind) in [
        ("message_rank", "integer"),
        ("message_timestamp", "string"),
        ("matching_messages", "integer"),
    ] {
        assert!(
            matched["required"]
                .as_array()
                .unwrap()
                .contains(&json!(field))
        );
        assert_eq!(matched["properties"][field]["type"], kind);
    }
    let response = &api["components"]["schemas"]["ConversationSearchResponse"];
    for field in ["results", "next_page", "history_unavailable", "timed_out"] {
        assert!(
            response["required"]
                .as_array()
                .unwrap()
                .contains(&json!(field))
        );
    }
}
