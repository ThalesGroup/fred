// Copyright Thales 2026
// SPDX-License-Identifier: Apache-2.0

//! Request extractors for every route. Rejections answer `ErrorBody` JSON with fixed
//! messages that never echo input: an unreadable JSON body is 400, well-formed path,
//! query or body values that do not match their type are 422.

use axum::{
    Json,
    extract::{
        FromRequest, FromRequestParts, OptionalFromRequest, Path, Query, Request,
        rejection::JsonRejection,
    },
    http::{HeaderMap, StatusCode, request::Parts},
};
use serde::{Deserialize, Deserializer, de::DeserializeOwned};

use crate::error::{AppError, AppResult};
use uuid::Uuid;

/// With `serde(default)`, omitted keys stay None and explicit null is Some(None).
pub(crate) fn present<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

fn invalid_fields() -> AppError {
    AppError::problem(
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid_fields",
        "Invalid request fields",
    )
}

/// Exactly one caller-chosen UUID; retain the document API's error contract.
pub(crate) fn idempotency_key(headers: &HeaderMap) -> AppResult<Uuid> {
    let invalid = || {
        AppError::problem(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_fields",
            "Idempotency-Key must be one UUID",
        )
    };
    let mut values = headers.get_all("idempotency-key").iter();
    let key = values
        .next()
        .and_then(|value| value.to_str().ok())
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or_else(invalid)?;
    if values.next().is_some() {
        return Err(invalid());
    }
    Ok(key)
}

pub struct ApiPath<T>(pub T);
impl<T: DeserializeOwned + Send, S: Send + Sync> FromRequestParts<S> for ApiPath<T> {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, AppError> {
        Path::<T>::from_request_parts(parts, state)
            .await
            .map(|Path(value)| Self(value))
            .map_err(|_| invalid_fields())
    }
}

pub struct ApiQuery<T>(pub T);
impl<T: DeserializeOwned, S: Send + Sync> FromRequestParts<S> for ApiQuery<T> {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, AppError> {
        Query::<T>::from_request_parts(parts, state)
            .await
            .map(|Query(value)| Self(value))
            .map_err(|_| invalid_fields())
    }
}

pub struct ApiJson<T>(pub T);
impl<T, S> FromRequest<S> for ApiJson<T>
where
    Json<T>: FromRequest<S, Rejection = JsonRejection>,
    S: Send + Sync,
{
    type Rejection = AppError;
    async fn from_request(req: Request, state: &S) -> Result<Self, AppError> {
        Json::<T>::from_request(req, state)
            .await
            .map(|Json(value)| Self(value))
            .map_err(json_rejection)
    }
}

impl<T, S> OptionalFromRequest<S> for ApiJson<T>
where
    Json<T>: OptionalFromRequest<S, Rejection = JsonRejection>,
    S: Send + Sync,
{
    type Rejection = AppError;
    async fn from_request(req: Request, state: &S) -> Result<Option<Self>, AppError> {
        <Json<T> as OptionalFromRequest<S>>::from_request(req, state)
            .await
            .map(|body| body.map(|Json(value)| Self(value)))
            .map_err(json_rejection)
    }
}

fn json_rejection(rejection: JsonRejection) -> AppError {
    match rejection {
        JsonRejection::JsonDataError(_) => invalid_fields(),
        rejection if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE => AppError::problem(
            StatusCode::PAYLOAD_TOO_LARGE,
            "request_too_large",
            "The request body exceeds the limit",
        ),
        _ => AppError::problem(
            StatusCode::BAD_REQUEST,
            "invalid_json",
            "Expected a valid JSON request",
        ),
    }
}
