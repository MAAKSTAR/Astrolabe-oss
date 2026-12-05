// =============================================================================
// HTTP Handlers for /v1/system/runtimes*
// =============================================================================

use std::sync::Arc;

use axum::{extract::State, http::StatusCode, Json};

use crate::runtime_catalog::build_runtimes_response;
use crate::runtime_installer::{install_runtime, remove_runtime, select_runtime};
use crate::runtime_types::{
    InstallRuntimeRequest, RemoveRuntimeRequest, RuntimeActionResponse, RuntimeInstallState,
    RuntimesListResponse, SelectRuntimeRequest,
};
use crate::AppState;

/// GET /v1/system/runtimes
pub async fn list_runtimes_handler(
    State(state): State<Arc<AppState>>,
) -> Json<RuntimesListResponse> {
    Json(build_runtimes_response(&state).await)
}

/// POST /v1/system/runtimes/install
pub async fn install_runtime_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<InstallRuntimeRequest>,
) -> (StatusCode, Json<RuntimeActionResponse>) {
    let id = req.runtime_id.clone();
    match install_runtime(&state, req).await {
        Ok(resp) => (StatusCode::OK, Json(resp)),
        Err(msg) => {
            {
                let mut guard = state.runtime_install_states.write().await;
                guard.insert(
                    id.clone(),
                    RuntimeInstallState {
                        status: "error".to_string(),
                        percent: 0,
                        message: "Installation failed".to_string(),
                        error: Some(msg.clone()),
                    },
                );
            }
            (
                StatusCode::BAD_REQUEST,
                Json(RuntimeActionResponse {
                    success: false,
                    runtime_id: id,
                    backend: None,
                    version: None,
                    binary_path: None,
                    endpoint_url: None,
                    message: msg.clone(),
                    error: Some(msg),
                    runtime: None,
                }),
            )
        }
    }
}

/// POST /v1/system/runtimes/select
pub async fn select_runtime_handler(
    Json(req): Json<SelectRuntimeRequest>,
) -> (StatusCode, Json<RuntimeActionResponse>) {
    let id = req.runtime_id.clone();
    match select_runtime(req).await {
        Ok(resp) => (StatusCode::OK, Json(resp)),
        Err(msg) => (
            StatusCode::BAD_REQUEST,
            Json(RuntimeActionResponse {
                success: false,
                runtime_id: id,
                backend: None,
                version: None,
                binary_path: None,
                endpoint_url: None,
                message: msg.clone(),
                error: Some(msg),
                runtime: None,
            }),
        ),
    }
}

/// POST /v1/system/runtimes/remove
pub async fn remove_runtime_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RemoveRuntimeRequest>,
) -> (StatusCode, Json<RuntimeActionResponse>) {
    let id = req.runtime_id.clone();
    match remove_runtime(&state, req).await {
        Ok(resp) => (StatusCode::OK, Json(resp)),
        Err(msg) => (
            StatusCode::BAD_REQUEST,
            Json(RuntimeActionResponse {
                success: false,
                runtime_id: id,
                backend: None,
                version: None,
                binary_path: None,
                endpoint_url: None,
                message: msg.clone(),
                error: Some(msg),
                runtime: None,
            }),
        ),
    }
}
