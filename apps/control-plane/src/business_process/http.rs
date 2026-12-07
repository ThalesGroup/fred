// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0
use crate::api::AppState;
use axum::extract::DefaultBodyLimit;
use utoipa_axum::router::OpenApiRouter;

pub fn routes() -> OpenApiRouter<AppState> {
    super::workspace_http::routes()
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .route_layer(axum::middleware::from_fn(crate::documents::http::no_store))
}
