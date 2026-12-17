// Copyright Thales 2026
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

//! Control Plane's request logging and role audit on the shared stdout format.

use std::time::Instant;

use axum::{
    extract::{MatchedPath, Request},
    http::HeaderValue,
    middleware::Next,
    response::Response,
};
use fred_rust_sdk::logging::{AUDIT_TARGET, LogIdentity};
pub use fred_rust_sdk::logging::{HTTP_TARGET, LogFormat};
use tracing::{Instrument, Level};
use uuid::Uuid;

/// `role` is `api` for the server, `migration` or `job` for a one-shot command.
pub fn identity(role: &'static str) -> LogIdentity {
    LogIdentity {
        service: "control-plane",
        role,
        owner: "control_plane",
    }
}

#[derive(Clone)]
struct RouteTemplate(String);

/// Inner layer: hands the matched route template out to `request_logging`.
pub async fn expose_route(request: Request, next: Next) -> Response {
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map(|p| p.as_str().to_string());
    let mut response = next.run(request).await;
    if let Some(route) = route {
        response.extensions_mut().insert(RouteTemplate(route));
    }
    response
}

// Invitation tokens authorize membership: never keep them in HTTP completion or
// cancellation logs, including requests rejected before route matching.
fn logged_path(path: &str) -> &str {
    if path.starts_with("/control-plane/v1/team-join-links/") {
        "/control-plane/v1/team-join-links/{token}"
    } else {
        path
    }
}

/// fred-core `RequestLoggingMiddleware`: request and correlation ids on every log line of
/// the request and in the response headers, then one completion event on `http`.
pub async fn request_logging(request: Request, next: Next) -> Response {
    let (request_id, correlation_id) = (Uuid::new_v4(), Uuid::new_v4());
    let span = tracing::info_span!(
        target: "fred.telemetry",
        "control_plane.http",
        otel.kind = "server",
        otel.status_code = tracing::field::Empty,
        http.request.method = request.method().as_str(),
        http.response.status_code = tracing::field::Empty,
        fred.outcome = tracing::field::Empty,
        request_id = %request_id,
        correlation_id = %correlation_id,
        user_id = tracing::field::Empty,
    );
    fred_rust_sdk::telemetry::set_remote_parent(&span, request.headers());
    let mut completion = Completion {
        method: request.method().to_string(),
        path: logged_path(request.uri().path()).to_string(),
        started: Instant::now(),
        span: span.clone(),
        done: false,
    };
    let mut response = next.run(request).instrument(span).await;
    let headers = response.headers_mut();
    for (name, id) in [
        ("x-request-id", request_id),
        ("x-correlation-id", correlation_id),
    ] {
        if let Ok(value) = HeaderValue::from_str(&id.to_string()) {
            headers.insert(name, value);
        }
    }
    let route = response
        .extensions()
        .get::<RouteTemplate>()
        .map(|r| r.0.clone());
    completion.finish(route, Some(response.status().as_u16()), "responded");
    response
}

/// Routes the workers poll every few seconds, and the onboarding status the UI polls
/// every minute. A successful poll is routine: DEBUG, so INFO keeps the requests that
/// act. Failures keep WARN/ERROR; the work found is logged by its own handler and report.
const POLLED_ROUTES: [(&str, &str); 5] = [
    ("GET", "/capability-preparations/cleanup"),
    ("GET", "/document-processing/cleanup"),
    ("GET", "/me/onboarding"),
    ("GET", "/document-processing/vector-reindex/retired"),
    (
        "POST",
        "/internal/runtimes/{runtime_id}/conversation-traces/cleanup",
    ),
];

fn standard_method(method: &str) -> &str {
    match method {
        "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" => method,
        _ => "other",
    }
}

struct Completion {
    method: String,
    path: String,
    started: Instant,
    span: tracing::Span,
    done: bool,
}

impl Completion {
    fn finish(&mut self, route: Option<String>, status: Option<u16>, outcome: &str) {
        self.done = true;
        self.span.record("fred.outcome", outcome);
        if let Some(status) = status {
            self.span
                .record("http.response.status_code", i64::from(status));
        }
        // Server failures and dropped requests are errors even though log events
        // are deliberately excluded from OTel. Never attach an error description.
        if status.is_some_and(|status| status >= 500) || outcome != "responded" {
            self.span.record("otel.status_code", "ERROR");
        }
        let successful = outcome == "responded" && status.is_some_and(|s| s < 400);
        if successful && (self.path.ends_with("/healthz") || self.path.ends_with("/ready")) {
            return;
        }
        let elapsed = self.started.elapsed();
        let duration_ms = elapsed.as_secs_f64() * 1000.0;
        if let Some(status) = status {
            // Labels never take the raw path or a nonstandard method: both are client text.
            fred_rust_sdk::metrics::http_request(
                identity("api").service,
                route.as_deref().unwrap_or("unmatched"),
                standard_method(&self.method),
                status,
                elapsed,
            );
        }
        // Without a template (no route matched, or cancelled before routing), the path
        // alone locates the caller; `Uri::path` never carries the query string.
        let unmatched_path = route.is_none().then_some(self.path.as_str());
        let route_label = route.clone().unwrap_or_else(|| self.path.clone());
        let status_label = status.map_or("no response".to_string(), |s| s.to_string());
        let suffix = if outcome == "responded" {
            String::new()
        } else {
            format!(" | {outcome}")
        };
        let message = format!(
            "{} {route_label} → {status_label} | {duration_ms:.0}ms{suffix}",
            self.method
        );
        let _entered = self.span.enter();
        let route = route.unwrap_or_default();
        let http_status = status.map(u64::from);
        macro_rules! completion {
            ($level:expr) => {
                tracing::event!(
                    target: "http",
                    $level,
                    http_method = %self.method,
                    duration_ms,
                    outcome,
                    route = %route,
                    path = unmatched_path,
                    http_status,
                    "{}",
                    message
                )
            };
        }
        if successful
            && POLLED_ROUTES
                .iter()
                .any(|(method, path)| self.method == *method && route.ends_with(path))
        {
            completion!(Level::DEBUG);
        } else if successful {
            completion!(Level::INFO);
        } else if status.is_some_and(|s| s >= 500) || outcome == "failed" {
            completion!(Level::ERROR);
        } else {
            completion!(Level::WARN);
        }
    }
}

/// A request whose future is dropped before responding: the client went away.
impl Drop for Completion {
    fn drop(&mut self) {
        if !self.done {
            self.finish(None, None, "cancelled");
        }
    }
}

/// A successful role SQL statement is not a committed permission change. The caller
/// still owns commit/rollback; this event proves neither. No fabricated operator actor.
pub(crate) fn audit_relation(
    actor: Option<&str>,
    target: &str,
    relation: &str,
    resource: &str,
    grant: bool,
) {
    let event = if grant {
        "authz.relation.grant_written"
    } else {
        "authz.relation.revoke_written"
    };
    tracing::info!(target: AUDIT_TARGET, audit_event = event, actor_uid = actor,
        subject = format!("user:{target}"), relation, resource, outcome = "uncommitted", "[SECURITY] {event}");
}

#[cfg(test)]
mod tests {
    use super::*;
    use fred_rust_sdk::logging::StdoutLayer;
    use serde_json::Value;
    use std::{
        io::Write,
        sync::{Arc, Mutex},
    };
    use tracing_subscriber::prelude::*;

    #[derive(Clone, Default)]
    struct Buffer(Arc<Mutex<Vec<u8>>>);

    impl Write for Buffer {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(data);
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    // Proves: I16
    #[test]
    fn audit_relation_writes_the_role_change_fields() {
        for format in [LogFormat::Text, LogFormat::Json] {
            let buffer = Buffer::default();
            let sink = buffer.clone();
            let subscriber = tracing_subscriber::registry().with(StdoutLayer::new(
                identity("api"),
                format,
                false,
                move || sink,
            ));
            tracing::subscriber::with_default(subscriber, || {
                audit_relation(Some("actor-sub"), "target-sub", "analyst", "space:s1", true);
                audit_relation(None, "target-sub", "analyst", "space:s1", false);
            });
            let output = String::from_utf8(buffer.0.lock().unwrap().clone()).unwrap();
            let lines: Vec<Value> = output
                .lines()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect();
            assert_eq!(lines.len(), 2, "{output}");
            assert_eq!(lines[0]["audit_event"], "authz.relation.grant_written");
            assert_eq!(lines[0]["actor_uid"], "actor-sub");
            assert_eq!(lines[1]["audit_event"], "authz.relation.revoke_written");
            assert!(lines[1].get("actor_uid").is_none());
            for line in lines {
                assert_eq!(line["logger"], AUDIT_TARGET);
                assert_eq!(line["subject"], "user:target-sub");
                assert_eq!(line["relation"], "analyst");
                assert_eq!(line["resource"], "space:s1");
                assert_eq!(line["outcome"], "uncommitted");
            }
        }
    }

    // Proves: I13
    #[test]
    fn invitation_tokens_never_enter_request_paths() {
        assert_eq!(
            super::logged_path("/control-plane/v1/team-join-links/private-token"),
            "/control-plane/v1/team-join-links/{token}"
        );
        assert_eq!(
            super::logged_path("/control-plane/v1/spaces/id"),
            "/control-plane/v1/spaces/id"
        );
    }

    #[tokio::test]
    async fn requests_carry_ids_and_end_with_one_http_event() {
        use axum::{Router, body::Body, routing::get};
        use tower::ServiceExt;

        let buffer = Buffer::default();
        let sink = buffer.clone();
        let subscriber = tracing_subscriber::registry().with(StdoutLayer::new(
            identity("api"),
            LogFormat::Json,
            false,
            move || sink,
        ));
        let _guard = tracing::subscriber::set_default(subscriber);
        let app = Router::new()
            .route(
                "/spaces/{id}",
                get(|| async {
                    tracing::info!("in handler");
                    "ok"
                }),
            )
            .route("/healthz", get(|| async { "ok" }))
            .route_layer(axum::middleware::from_fn(expose_route))
            .layer(axum::middleware::from_fn(request_logging));

        let request = |uri: &str| Request::builder().uri(uri).body(Body::empty()).unwrap();
        let response = app.clone().oneshot(request("/spaces/42")).await.unwrap();
        let request_id = response.headers()["x-request-id"]
            .to_str()
            .unwrap()
            .to_string();
        assert!(response.headers().contains_key("x-correlation-id"));
        app.oneshot(request("/healthz")).await.unwrap();

        let text = String::from_utf8(buffer.0.lock().unwrap().clone()).unwrap();
        let lines: Vec<Value> = text
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(
            lines.len(),
            2,
            "handler line and one completion, no healthz: {text}"
        );
        assert_eq!(lines[0]["message"], "in handler");
        let done = &lines[1];
        assert_eq!(done["logger"], "http");
        assert_eq!(done["severity"], "INFO");
        assert_eq!(done["route"], "/spaces/{id}");
        assert_eq!(done["http_status"], 200);
        assert_eq!(done["outcome"], "responded");
        for line in &lines {
            assert_eq!(line["request_id"], request_id.as_str());
        }
    }

    #[tokio::test]
    async fn an_unmatched_request_names_its_path_without_the_query() {
        use axum::{Router, body::Body, routing::get};
        use tower::ServiceExt;

        let buffer = Buffer::default();
        let sink = buffer.clone();
        let subscriber = tracing_subscriber::registry().with(StdoutLayer::new(
            identity("api"),
            LogFormat::Json,
            false,
            move || sink,
        ));
        let _guard = tracing::subscriber::set_default(subscriber);
        let app = Router::new()
            .route("/spaces/{id}", get(|| async { "ok" }))
            .route_layer(axum::middleware::from_fn(expose_route))
            .layer(axum::middleware::from_fn(request_logging));
        let request = |uri: &str| Request::builder().uri(uri).body(Body::empty()).unwrap();
        app.clone()
            .oneshot(request("/retired/7?secret=x"))
            .await
            .unwrap();
        app.oneshot(request("/spaces/42?secret=x")).await.unwrap();

        let text = String::from_utf8(buffer.0.lock().unwrap().clone()).unwrap();
        let lines: Vec<Value> = text
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 2, "{text}");
        assert_eq!(lines[0]["severity"], "WARNING");
        let message = lines[0]["message"].as_str().unwrap();
        assert!(message.starts_with("GET /retired/7 → 404 |"), "{text}");
        assert_eq!(lines[0]["path"], "/retired/7");
        assert_eq!(lines[0]["route"], "");
        // A matched request keeps its template and carries no raw path.
        assert_eq!(lines[1]["route"], "/spaces/{id}");
        assert!(lines[1].get("path").is_none(), "{text}");
        assert!(!text.contains("secret"), "{text}");
        // Metrics never carry a raw path, matched or not.
        let scraped = fred_rust_sdk::metrics::render().unwrap();
        for route in ["unmatched", "/spaces/{id}"] {
            assert!(
                scraped.contains(&format!(r#"route="{route}""#)),
                "{scraped}"
            );
        }
        assert!(!scraped.contains("/retired/7") && !scraped.contains("/spaces/42"));
    }

    #[tokio::test]
    async fn a_successful_worker_poll_is_debug_and_its_report_stays_info() {
        use axum::{Router, body::Body, http::Method, routing::get};
        use tower::ServiceExt;

        let buffer = Buffer::default();
        let sink = buffer.clone();
        let subscriber = tracing_subscriber::registry().with(StdoutLayer::new(
            identity("api"),
            LogFormat::Json,
            false,
            move || sink,
        ));
        let _guard = tracing::subscriber::set_default(subscriber);
        let app = Router::new()
            .route(
                "/document-processing/cleanup",
                get(|| async { "[]" }).post(|| async { "ok" }),
            )
            .route_layer(axum::middleware::from_fn(expose_route))
            .layer(axum::middleware::from_fn(request_logging));
        let request = |method: Method| {
            Request::builder()
                .method(method)
                .uri("/document-processing/cleanup")
                .body(Body::empty())
                .unwrap()
        };
        app.clone().oneshot(request(Method::GET)).await.unwrap();
        app.oneshot(request(Method::POST)).await.unwrap();

        let text = String::from_utf8(buffer.0.lock().unwrap().clone()).unwrap();
        let severities: Vec<String> = text
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap()["severity"].to_string())
            .collect();
        assert_eq!(severities, ["\"DEBUG\"", "\"INFO\""], "{text}");
    }
    #[tokio::test]
    async fn routine_polls_preserve_failure_severity() {
        use axum::{
            Router,
            body::Body,
            http::{Method, StatusCode},
            routing::{get, post},
        };
        use tower::ServiceExt;
        for (method, path) in [
            (
                Method::POST,
                "/internal/runtimes/{runtime_id}/conversation-traces/cleanup",
            ),
            (Method::GET, "/document-processing/vector-reindex/retired"),
        ] {
            for (status, severity) in [
                (StatusCode::OK, "DEBUG"),
                (StatusCode::UNAUTHORIZED, "WARNING"),
                (StatusCode::FORBIDDEN, "WARNING"),
                (StatusCode::INTERNAL_SERVER_ERROR, "ERROR"),
            ] {
                let buffer = Buffer::default();
                let sink = buffer.clone();
                let subscriber = tracing_subscriber::registry().with(StdoutLayer::new(
                    identity("api"),
                    LogFormat::Json,
                    false,
                    move || sink,
                ));
                let _guard = tracing::subscriber::set_default(subscriber);
                let handler = if method == Method::POST {
                    post(move || async move { status })
                } else {
                    get(move || async move { status })
                };
                let app = Router::new()
                    .route(path, handler)
                    .route_layer(axum::middleware::from_fn(expose_route))
                    .layer(axum::middleware::from_fn(request_logging));
                let request = Request::builder()
                    .method(method.clone())
                    .uri(path.replace("{runtime_id}", "synthetic"))
                    .body(Body::empty())
                    .unwrap();
                app.oneshot(request).await.unwrap();
                let text = String::from_utf8(buffer.0.lock().unwrap().clone()).unwrap();
                let events: Vec<Value> = text
                    .lines()
                    .map(|l| serde_json::from_str(l).unwrap())
                    .collect();
                assert_eq!(events.len(), 1, "{text}");
                assert_eq!(events[0]["severity"], severity, "{text}");
            }
        }
    }
}
