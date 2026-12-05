// =============================================================================
// API Auth Endpoints & Bearer Token Verification Middleware
// =============================================================================

use std::sync::Arc;
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde::Deserialize;
use crate::AppState;

#[derive(Debug, Deserialize)]
pub struct CreateKeyRequest {
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Deserialize)]
pub struct RevokeKeyRequest {
    pub id: String,
}

#[derive(Debug, Deserialize)]
pub struct ToggleAuthRequest {
    pub auth_required: bool,
}

/// GET /v1/auth/keys — List all public API keys (masked tokens)
pub async fn list_api_keys(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let store = state.api_keys.read().await;
    let keys = store.list_public_keys();
    let auth_required = store.auth_required;

    Ok(Json(serde_json::json!({
        "object": "list",
        "data": keys,
        "auth_required": auth_required
    })))
}

/// POST /v1/auth/keys — Generate a new API key
pub async fn create_api_key(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateKeyRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let mut store = state.api_keys.write().await;
    let created = store.generate_key(&req.label)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    tracing::info!("🔑 Generated new Astrolabe API Key: {} ('{}')", created.prefix, created.label);

    Ok(Json(serde_json::json!({
        "id": created.id,
        "label": created.label,
        "prefix": created.prefix,
        "key": created.key,
        "created_at": created.created_at
    })))
}

/// DELETE /v1/auth/keys/{id} — Revoke an API key
pub async fn revoke_api_key(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let mut store = state.api_keys.write().await;
    let success = store.revoke_key(&id);
    if success {
        tracing::info!("🗑️ Revoked Astrolabe API Key: {}", id);
        Ok(Json(serde_json::json!({ "success": true, "id": id })))
    } else {
        Err((StatusCode::NOT_FOUND, format!("API key '{}' not found", id)))
    }
}

/// POST /v1/auth/keys/revoke — Revoke an API key via JSON POST
pub async fn revoke_api_key_post(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RevokeKeyRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let mut store = state.api_keys.write().await;
    let success = store.revoke_key(&req.id);
    if success {
        tracing::info!("🗑️ Revoked Astrolabe API Key: {}", req.id);
        Ok(Json(serde_json::json!({ "success": true, "id": req.id })))
    } else {
        Err((StatusCode::NOT_FOUND, format!("API key '{}' not found", req.id)))
    }
}

/// POST /v1/auth/toggle — Enable or disable API key enforcement
pub async fn toggle_auth(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ToggleAuthRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let mut store = state.api_keys.write().await;
    store.set_auth_required(req.auth_required);
    tracing::info!("🔒 Astrolabe API Key Enforcement is now: {}", if req.auth_required { "ENABLED" } else { "OPTIONAL" });

    Ok(Json(serde_json::json!({
        "success": true,
        "auth_required": req.auth_required
    })))
}

/// GET /v1/auth/status — Check whether authentication is required and key counts
pub async fn auth_status(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let store = state.api_keys.read().await;
    Ok(Json(serde_json::json!({
        "auth_required": store.auth_required,
        "total_keys": store.keys.len()
    })))
}

/// Verify Bearer token from incoming request headers
pub async fn verify_auth(
    state: &Arc<AppState>,
    headers: &HeaderMap,
) -> Result<(), (StatusCode, String)> {
    let auth_header_opt = headers.get(axum::http::header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok());

    let auth_required = state.api_keys.read().await.auth_required;

    if auth_required {
        let auth_str = auth_header_opt.ok_or_else(|| {
            (
                StatusCode::UNAUTHORIZED,
                serde_json::json!({
                    "error": {
                        "message": "Missing API key. Please provide 'Authorization: Bearer sk-astro-...' in your request headers.",
                        "type": "invalid_request_error",
                        "param": null,
                        "code": "missing_api_key"
                    }
                }).to_string()
            )
        })?;

        let is_valid = {
            let mut store = state.api_keys.write().await;
            store.validate_token(auth_str)
        };

        if !is_valid {
            return Err((
                StatusCode::UNAUTHORIZED,
                serde_json::json!({
                    "error": {
                        "message": "Invalid API key provided. Please check or generate your API key in Astrolabe Settings > API Keys.",
                        "type": "invalid_request_error",
                        "param": null,
                        "code": "invalid_api_key"
                    }
                }).to_string()
            ));
        }
    } else if let Some(auth_str) = auth_header_opt {
        // Even when optional, if a client passes a key, validate and update last_used_at
        let mut store = state.api_keys.write().await;
        let _ = store.validate_token(auth_str);
    }

    Ok(())
}
