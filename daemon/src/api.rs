// =============================================================================
// API Module — OpenAI-Compatible HTTP Endpoints
// =============================================================================
// Exposes:
//   POST /v1/chat/completions   — Streaming SSE inference (OpenAI format)
//   GET  /v1/models             — List loaded + local models
//   POST /v1/models/load        — Load a .gguf model into memory
//   POST /v1/models/unload      — Unload the active model
//   POST /v1/models/download    — Download a model from HuggingFace
//   GET  /v1/models/search      — Search HuggingFace for GGUF models
//   GET  /v1/health             — Health check + system info
// =============================================================================

use std::sync::Arc;
use std::path::{Path, PathBuf};

use crate::diffusion_common::normalize_sd_flash_attn;
use crate::diffusion_companions::resolve_pipeline_companions;

use axum::{
    Router,
    Json,
    extract::{DefaultBodyLimit, Query, State},
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    routing::{get, post},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::engine::{EngineConfig, InferenceEngine};
use crate::models;
use crate::hardware;

// =============================================================================
// Router
// =============================================================================

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/v1/chat/completions", post(chat_completions))
        .route("/v1/images/generations", post(crate::diffusion_images::generate_images))
        .route("/v1/images/edits", post(crate::diffusion_images::edit_images))
        .route("/v1/videos/generations", post(crate::diffusion_videos::generate_videos))
        .route("/v1/diffusion/status", get(crate::diffusion_runner::diffusion_status_handler))
        .route("/v1/diffusion/cancel", post(crate::diffusion_runner::diffusion_cancel_handler))
        .route("/v1/models", get(list_models))
        .route("/v1/models/load", post(load_model))
        .route("/v1/models/load/status", get(load_status))
        .route("/v1/models/unload", post(unload_model))
        .route("/v1/models/clear_kv", post(clear_kv_cache))
        .route("/v1/models/organize", post(organize_models_handler))
        .route("/v1/models/move", post(move_model_handler))
        .route("/v1/models/download", post(download_model))
        .route("/v1/models/downloads", get(active_downloads))
        .route("/v1/models/downloads/control", post(control_download))
        .route("/v1/models/search", get(search_models))
        .route("/v1/models/tree", get(repo_tree))
        .route("/v1/health", get(health_check))
        .route("/v1/system/config", get(get_system_config).post(update_system_config))
        .route("/v1/system/install_sglang", post(install_sglang))
        .route("/v1/system/llama-version", get(crate::llama_updater::check_llama_update_handler))
        .route("/v1/system/llama-update", post(crate::llama_updater::install_llama_update_handler))
        .route("/v1/system/runtimes", get(crate::runtime_api::list_runtimes_handler))
        .route("/v1/system/runtimes/install", post(crate::runtime_api::install_runtime_handler))
        .route("/v1/system/runtimes/select", post(crate::runtime_api::select_runtime_handler))
        .route("/v1/system/runtimes/remove", post(crate::runtime_api::remove_runtime_handler))
        .route("/v1/auth/keys", get(crate::api_auth::list_api_keys).post(crate::api_auth::create_api_key))
        .route("/v1/auth/keys/{id}", axum::routing::delete(crate::api_auth::revoke_api_key))
        .route("/v1/auth/keys/revoke", post(crate::api_auth::revoke_api_key_post))
        .route("/v1/auth/toggle", post(crate::api_auth::toggle_auth))
        .route("/v1/auth/status", get(crate::api_auth::auth_status))
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .with_state(state)
}

/// POST /v1/system/install_sglang — Installs SGLang via pip
async fn install_sglang() -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let output = tokio::process::Command::new("pip")
        .arg("install")
        .arg("sglang[all]")
        .output()
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to run pip: {}", e)))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err((StatusCode::INTERNAL_SERVER_ERROR, format!("pip install failed: {}", err)));
    }

    Ok(Json(serde_json::json!({
        "status": "success",
        "message": "SGLang installed successfully",
    })))
}

// =============================================================================
// Request / Response Types (OpenAI-Compatible)
// =============================================================================

#[derive(Debug, Deserialize)]
#[allow(dead_code)] // OpenAI request payload fields kept for schema compatibility
struct ChatCompletionRequest {
    model: Option<String>,
    messages: Vec<ChatMessage>,
    #[serde(default = "default_max_tokens")]
    max_tokens: u32,
    #[serde(default = "default_true")]
    stream: bool,
    temperature: Option<f32>,
    top_p: Option<f32>,
    repeat_penalty: Option<f32>,
    presence_penalty: Option<f32>,
    frequency_penalty: Option<f32>,
    tools: Option<serde_json::Value>,
}

fn default_max_tokens() -> u32 { 4096 }
fn default_true() -> bool { true }

#[derive(Debug, Deserialize, Serialize, Clone)]
struct ChatMessage {
    role: String,
    content: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_calls: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_call_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

#[derive(Serialize)]
struct ChatCompletionChunk {
    id: String,
    object: String,
    created: u64,
    model: String,
    choices: Vec<ChunkChoice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<crate::engine::InferenceMetrics>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_tokens: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_processed: Option<usize>,
}

#[derive(Serialize)]
struct ChunkChoice {
    index: u32,
    delta: ChunkDelta,
    finish_reason: Option<String>,
}

#[derive(Serialize)]
struct ChunkDelta {
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    content: Option<String>,
}

#[derive(Serialize)]
struct ModelsResponse {
    object: String,
    data: Vec<ModelInfo>,
}

#[derive(Serialize)]
pub struct ModelInfo {
    pub id: String,
    pub object: String,
    pub owned_by: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component_role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_display: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_context_length: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_layers: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub architecture: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantization: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loaded: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_capabilities: Option<crate::reasoning::ReasoningCapabilities>,
}

#[derive(Deserialize, Debug, Clone, Default)]
pub struct LoadRequest {
    #[serde(alias = "modelId", alias = "model")]
    pub model_path: String,
    #[serde(default = "default_ctx", alias = "ctxSize")]
    pub ctx_size: u32,
    #[serde(default = "default_gpu_layers", alias = "nGPULayers", alias = "gpuLayers")]
    pub n_gpu_layers: i32,
    #[serde(default = "default_zero", alias = "nThreads", alias = "threads")]
    pub n_threads: u32,
    #[serde(default = "default_batch", alias = "nBatch", alias = "batch")]
    pub n_batch: u32,
    #[serde(default = "default_ubatch", alias = "nUbatch", alias = "ubatch")]
    pub n_ubatch: u32,
    #[serde(default, alias = "backendPreference")]
    pub backend_preference: Option<String>,
    #[serde(default = "default_true", alias = "useMmap")]
    pub use_mmap: bool,
    #[serde(default = "default_true", alias = "flashAttn")]
    pub flash_attn: bool,
    #[serde(default, alias = "offloadContextToCpu")]
    pub offload_context_to_cpu: Option<bool>,
    #[serde(default, alias = "noKvOffload")]
    pub no_kv_offload: Option<bool>,
    #[serde(default, alias = "modelFamily")]
    pub model_family: Option<String>,
    #[serde(default)]
    pub modality: Option<String>,
    #[serde(default)]
    pub steps: Option<u32>,
    #[serde(default, alias = "cfgScale")]
    pub cfg_scale: Option<f32>,
    #[serde(default)]
    pub resolution: Option<String>,
    #[serde(default, alias = "vaeTiling")]
    pub vae_tiling: Option<bool>,
    #[serde(default, alias = "temporalTiling")]
    pub temporal_tiling: Option<bool>,
    #[serde(default)]
    pub sampler: Option<String>,
    #[serde(default, alias = "clipPath")]
    pub clip_path: Option<String>,
    #[serde(default, alias = "vaePath")]
    pub vae_path: Option<String>,
    #[serde(default, alias = "t5Path")]
    pub t5_path: Option<String>,
    #[serde(default, alias = "loraPath")]
    pub lora_path: Option<String>,
    #[serde(default, alias = "loraScale")]
    pub lora_scale: Option<f32>,
    #[serde(default, alias = "videoFrames")]
    pub video_frames: Option<u32>,
    #[serde(default)]
    pub fps: Option<u32>,
    #[serde(default, alias = "flowShift")]
    pub flow_shift: Option<f32>,
    #[serde(default, alias = "offloadToCpu")]
    pub offload_to_cpu: Option<bool>,
    #[serde(default, alias = "diffusionFlashAttn", alias = "videoFlashAttn")]
    pub diffusion_flash_attn: Option<String>,
    #[serde(default, alias = "cacheTypeK", alias = "cache_type_k")]
    pub cache_type_k: Option<String>,
    #[serde(default, alias = "cacheTypeV", alias = "cache_type_v")]
    pub cache_type_v: Option<String>,
    #[serde(default, alias = "kvQuant", alias = "kv_quant")]
    pub kv_quant: Option<String>,
    #[serde(default, alias = "runtimeId")]
    pub runtime_id: Option<String>,
    #[serde(default, alias = "tensorParallelSize", alias = "tp")]
    pub tensor_parallel_size: Option<u32>,
    #[serde(default, alias = "gpuMemoryUtilization", alias = "gpuMemUtil")]
    pub gpu_memory_utilization: Option<f32>,
    #[serde(default, alias = "lazyMode")]
    pub lazy_mode: Option<String>,
    #[serde(default, alias = "offloadPleToCpu")]
    pub offload_ple_to_cpu: Option<bool>,
    #[serde(default, alias = "plePath")]
    pub ple_path: Option<String>,
    #[serde(default, alias = "overrideTensor")]
    pub override_tensor: Option<String>,
    #[serde(default, alias = "speculativeType")]
    pub speculative_type: Option<String>,
    #[serde(default, alias = "specDraftModel")]
    pub spec_draft_model: Option<String>,
    #[serde(default, alias = "specDraftNGpuLayers")]
    pub spec_draft_n_gpu_layers: Option<i32>,
    #[serde(default, alias = "specDraftNMax")]
    pub spec_draft_n_max: Option<u32>,
    #[serde(default, alias = "specDraftNMin")]
    pub spec_draft_n_min: Option<u32>,
    #[serde(default, alias = "lookupCachePath")]
    pub lookup_cache_path: Option<String>,
    #[serde(default, alias = "reasoningMode")]
    pub reasoning_mode: Option<String>,
    #[serde(default, alias = "reasoningEffort")]
    pub reasoning_effort: Option<String>,
    #[serde(default, alias = "reasoningBudget")]
    pub reasoning_budget: Option<i32>,
    #[serde(default, alias = "mmprojPath")]
    pub mmproj_path: Option<String>,
    #[serde(default, alias = "cacheRamMib")]
    pub cache_ram_mib: Option<i32>,
}

#[derive(Debug, Serialize)]
struct LoadStatusResponse {
    loading: Option<crate::LoadingProgressDto>,
}

#[derive(Debug, Deserialize)]
struct OrganizeModelsRequest {
    #[serde(default)]
    dry_run: bool,
}

#[derive(Debug, Deserialize)]
struct MoveModelRequest {
    id_or_path: String,
    target_modality: String,
    #[serde(default)]
    component_role: Option<String>,
}

fn default_ctx() -> u32 { 131072 }
fn default_gpu_layers() -> i32 { -1 }
fn default_zero() -> u32 { 0 }
fn default_batch() -> u32 { 2048 }
fn default_ubatch() -> u32 { 512 }

#[derive(Deserialize)]
struct DownloadRequest {
    url: String,
    filename: String,
    #[serde(default)]
    hf_token: Option<String>,
    #[serde(default)]
    use_mirror: Option<bool>,
    #[serde(default)]
    repo_id: Option<String>,
    #[serde(default)]
    pipeline_tag: Option<String>,
    #[serde(default)]
    tags: Option<Vec<String>>,
    #[serde(default)]
    modality_hint: Option<String>,
    #[serde(default)]
    component_role: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SystemConfigRequest {
    #[serde(default)]
    hf_token: Option<String>,
    #[serde(default)]
    use_mirror: Option<bool>,
}

#[derive(Deserialize)]
struct SearchQuery {
    q: String,
    page: Option<usize>,
}

#[derive(Deserialize)]
struct RepoTreeQuery {
    repo: String,
}

#[derive(Serialize)]
struct HealthResponse {
    status: String,
    version: String,
    hardware: HardwareSummary,
    active_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ctx_size: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_reasoning_capabilities: Option<crate::reasoning::ReasoningCapabilities>,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_diffusion: Option<ActiveDiffusionConfigDto>,
    loading_model: Option<crate::LoadingProgressDto>,
}

#[derive(Serialize, Clone)]
struct ActiveDiffusionConfigDto {
    pub model_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modality: Option<String>,
    pub resolution: Option<String>,
    pub steps: Option<u32>,
    pub cfg_scale: Option<f32>,
    pub sampler: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_frames: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flow_shift: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vae_tiling: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temporal_tiling: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offload_to_cpu: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diffusion_flash_attn: Option<String>,
}

#[derive(Serialize)]
struct HardwareSummary {
    cpu: String,
    cpu_threads: usize,
    memory_gb: f64,
    used_memory_gb: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    available_memory_gb: Option<f64>,
    memory_percent: f64,
    cpu_temp: Option<f32>,
    gpu_temp: Option<f32>,
    max_temp: f32,
    is_thermal_throttled: bool,
    gpu: String,
    recommended_backend: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    vram_total_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vram_used_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    vram_free_mb: Option<u64>,
    unified_memory: bool,
}

// =============================================================================
// Handlers
// =============================================================================

fn model_matches(active_path: &str, requested: &str) -> bool {
    if active_path == requested {
        return true;
    }
    let active_lower = active_path.to_lowercase();
    let req_lower = requested.to_lowercase();
    let req_clean = req_lower.trim_end_matches(".gguf");

    if let Some(fname) = Path::new(active_path).file_name().and_then(|n| n.to_str()) {
        let fname_lower = fname.to_lowercase();
        let fname_clean = fname_lower.trim_end_matches(".gguf");
        if fname_lower == req_lower || fname_clean == req_clean {
            return true;
        }
        if fname_clean.contains(req_clean) || req_clean.contains(fname_clean) {
            return true;
        }
    }

    active_lower.contains(req_clean)
}

fn find_matching_local_model(models_dir: &str, requested: &str) -> Option<String> {
    let req_lower = requested.to_lowercase();
    let req_clean = req_lower.trim_end_matches(".gguf");
    let available = models::list_local_models(models_dir);

    // 1. Exact path or relative path match
    for m in &available {
        if m.path == requested || m.relative_path.as_deref() == Some(requested) {
            return Some(m.path.clone());
        }
    }
    // 2. Exact name or clean name match
    for m in &available {
        let name_lower = m.name.to_lowercase();
        let name_clean = name_lower.trim_end_matches(".gguf");
        if name_lower == req_lower || name_clean == req_clean {
            return Some(m.path.clone());
        }
    }
    // 3. Substring match
    for m in &available {
        let name_lower = m.name.to_lowercase();
        let name_clean = name_lower.trim_end_matches(".gguf");
        if name_clean.contains(req_clean) || req_clean.contains(name_clean) {
            return Some(m.path.clone());
        }
    }
    None
}

fn load_saved_model_preference(model_file: &str) -> Option<serde_json::Value> {
    let home = std::env::var("HOME").ok().or_else(|| std::env::var("USERPROFILE").ok())?;
    let pref_path = Path::new(&home).join(".exovon").join("model_preferences.json");
    if pref_path.exists() {
        if let Ok(content) = std::fs::read_to_string(&pref_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(obj) = val.as_object() {
                    if let Some(p) = obj.get(model_file) {
                        return Some(p.clone());
                    }
                    if let Some(base) = Path::new(model_file).file_name().and_then(|n| n.to_str()) {
                        if let Some(p) = obj.get(base) {
                            return Some(p.clone());
                        }
                    }
                }
            }
        }
    }
    None
}

fn build_load_request_for_model(path: &str) -> LoadRequest {
    let fname = Path::new(path).file_name().and_then(|n| n.to_str()).unwrap_or(path);
    let pref = load_saved_model_preference(fname);

    let ctx_size = pref.as_ref()
        .and_then(|p| p.get("ctxSize"))
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
        .unwrap_or_else(default_ctx);

    let n_gpu_layers = pref.as_ref()
        .and_then(|p| p.get("nGPULayers"))
        .and_then(|v| v.as_i64())
        .map(|v| v as i32)
        .unwrap_or(-1);

    let n_threads = pref.as_ref()
        .and_then(|p| p.get("nThreads"))
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
        .unwrap_or_else(default_zero);

    let n_batch = pref.as_ref()
        .and_then(|p| p.get("nBatch"))
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
        .unwrap_or_else(default_batch);

    let n_ubatch = pref.as_ref()
        .and_then(|p| p.get("nUbatch"))
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
        .unwrap_or_else(default_ubatch);

    let flash_attn = pref.as_ref()
        .and_then(|p| p.get("flashAttn"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    let use_mmap = pref.as_ref()
        .and_then(|p| p.get("useMmap"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    let offload_context_to_cpu = pref.as_ref()
        .and_then(|p| p.get("offloadContextToCpu"))
        .and_then(|v| v.as_bool());

    let no_kv_offload = pref.as_ref()
        .and_then(|p| p.get("noKvOffload"))
        .and_then(|v| v.as_bool());

    let runtime_id = pref.as_ref()
        .and_then(|p| p.get("runtimeId").or_else(|| p.get("runtime_id")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let tensor_parallel_size = pref.as_ref()
        .and_then(|p| p.get("tensorParallelSize").or_else(|| p.get("tensor_parallel_size")))
        .and_then(|v| v.as_u64())
        .map(|v| v as u32);

    let gpu_memory_utilization = pref.as_ref()
        .and_then(|p| p.get("gpuMemoryUtilization").or_else(|| p.get("gpu_memory_utilization")))
        .and_then(|v| v.as_f64())
        .map(|v| v as f32);

    let lazy_mode = pref.as_ref()
        .and_then(|p| p.get("lazyMode").or_else(|| p.get("lazy_mode")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let offload_ple_to_cpu = pref.as_ref()
        .and_then(|p| p.get("offloadPleToCpu").or_else(|| p.get("offload_ple_to_cpu")))
        .and_then(|v| v.as_bool());

    let ple_path = pref.as_ref()
        .and_then(|p| p.get("plePath").or_else(|| p.get("ple_path")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let override_tensor = pref.as_ref()
        .and_then(|p| p.get("overrideTensor").or_else(|| p.get("override_tensor")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let speculative_type = pref.as_ref()
        .and_then(|p| p.get("speculativeType").or_else(|| p.get("speculative_type")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let spec_draft_model = pref.as_ref()
        .and_then(|p| p.get("specDraftModel").or_else(|| p.get("spec_draft_model")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let spec_draft_n_gpu_layers = pref.as_ref()
        .and_then(|p| p.get("specDraftNGpuLayers").or_else(|| p.get("spec_draft_n_gpu_layers")))
        .and_then(|v| v.as_i64())
        .map(|v| v as i32);

    let spec_draft_n_max = pref.as_ref()
        .and_then(|p| p.get("specDraftNMax").or_else(|| p.get("spec_draft_n_max")))
        .and_then(|v| v.as_u64())
        .map(|v| v as u32);

    let spec_draft_n_min = pref.as_ref()
        .and_then(|p| p.get("specDraftNMin").or_else(|| p.get("spec_draft_n_min")))
        .and_then(|v| v.as_u64())
        .map(|v| v as u32);

    let lookup_cache_path = pref.as_ref()
        .and_then(|p| p.get("lookupCachePath").or_else(|| p.get("lookup_cache_path")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let reasoning_mode = pref.as_ref()
        .and_then(|p| p.get("reasoningMode").or_else(|| p.get("reasoning_mode")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let reasoning_effort = pref.as_ref()
        .and_then(|p| p.get("reasoningEffort").or_else(|| p.get("reasoning_effort")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    let reasoning_budget = pref.as_ref()
        .and_then(|p| p.get("reasoningBudget").or_else(|| p.get("reasoning_budget")))
        .and_then(|v| v.as_i64())
        .map(|v| v as i32);

    LoadRequest {
        model_path: path.to_string(),
        ctx_size,
        n_gpu_layers,
        n_threads,
        n_batch,
        n_ubatch,
        use_mmap,
        flash_attn,
        offload_context_to_cpu,
        no_kv_offload,
        runtime_id,
        tensor_parallel_size,
        gpu_memory_utilization,
        lazy_mode,
        offload_ple_to_cpu,
        ple_path,
        override_tensor,
        speculative_type,
        spec_draft_model,
        spec_draft_n_gpu_layers,
        spec_draft_n_max,
        spec_draft_n_min,
        lookup_cache_path,
        reasoning_mode,
        reasoning_effort,
        reasoning_budget,
        ..Default::default()
    }
}

/// POST /v1/chat/completions — OpenAI-compatible streaming inference
async fn chat_completions(
    State(state): State<Arc<AppState>>,
    headers: axum::http::HeaderMap,
    req_body: axum::body::Bytes,
) -> Result<axum::response::Response, (StatusCode, String)> {
    // 1. Verify authentication (Bearer token)
    crate::api_auth::verify_auth(&state, &headers).await?;

    let req: ChatCompletionRequest = serde_json::from_slice(&req_body)
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("Invalid JSON: {}", e)))?;

    // 2. Dynamic Model Resolution: Auto-swap model if caller requested a different one
    if let Some(ref requested_model) = req.model {
        let req_clean = requested_model.trim();
        if !req_clean.is_empty() && req_clean != "default" {
            let active_str_opt = state.active_model.read().await.clone();
            let is_matched = active_str_opt.as_deref().map(|act| model_matches(act, req_clean)).unwrap_or(false);
            if !is_matched {
                if let Some(target_path) = find_matching_local_model(&state.models_dir, req_clean) {
                    tracing::info!("🔄 Dynamic model switch requested: '{}' -> '{}'", req_clean, target_path);
                    let load_req = build_load_request_for_model(&target_path);
                    if let Err(e) = load_model_internal(&state, load_req).await {
                        tracing::warn!("Failed auto-swapping model for '{}': {:?}", req_clean, e);
                    }
                }
            }
        }
    }

    let engine_guard = state.engine.read().await;
    let engine = engine_guard
        .as_ref()
        .ok_or((StatusCode::SERVICE_UNAVAILABLE, "No model loaded. Please load a model or specify a valid local model name in request.".to_string()))?;

    match engine {
        crate::ActiveEngine::Llama(llama_engine) => {
            let model_name = llama_engine.model_name.clone();
            let prompt = build_prompt(&req.messages, &model_name);

            // Extract sampling parameters from request (with sensible defaults)
            let temperature = req.temperature.unwrap_or(0.7);
            let top_p = req.top_p.unwrap_or(0.9);
            let top_k = 40; // OpenAI doesn't expose top_k, use a sensible default
            let repeat_penalty = req.repeat_penalty
                .or_else(|| req.frequency_penalty.map(|f| 1.0 + f * 0.1))
                .unwrap_or(1.15); // Strong repetition penalty for local models

            // Launch inference on a dedicated OS thread via the engine
            let mut rx = llama_engine.generate_stream(&prompt, req.max_tokens, temperature, top_p, top_k, repeat_penalty);

            // Drop the read lock before streaming
            drop(engine_guard);

            let stream = async_stream::stream! {
                let id = format!("chatcmpl-{}", uuid_v4());
                let created = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();

                // First chunk: role
                yield Ok::<_, std::convert::Infallible>(Event::default().data(serde_json::to_string(&ChatCompletionChunk {
                    id: id.clone(),
                    object: "chat.completion.chunk".to_string(),
                    created,
                    model: model_name.clone(),
                    choices: vec![ChunkChoice {
                        index: 0,
                        delta: ChunkDelta {
                            role: Some("assistant".to_string()),
                            content: None,
                        },
                        finish_reason: None,
                    }],
                    usage: None,
                    prompt_tokens: None,
                    prompt_processed: None,
                }).unwrap()));

                // Token chunks
                while let Some(chunk) = rx.recv().await {
                    if chunk.is_final {
                        // Final chunk with finish_reason and full usage metrics
                        yield Ok::<_, std::convert::Infallible>(Event::default().data(serde_json::to_string(&ChatCompletionChunk {
                            id: id.clone(),
                            object: "chat.completion.chunk".to_string(),
                            created,
                            model: model_name.clone(),
                            choices: vec![ChunkChoice {
                                index: 0,
                                delta: ChunkDelta { role: None, content: None },
                                finish_reason: Some("stop".to_string()),
                            }],
                            usage: chunk.metrics,
                            prompt_tokens: chunk.prompt_tokens,
                            prompt_processed: chunk.prompt_processed,
                        }).unwrap()));
                        break;
                    }

                    yield Ok::<_, std::convert::Infallible>(Event::default().data(serde_json::to_string(&ChatCompletionChunk {
                        id: id.clone(),
                        object: "chat.completion.chunk".to_string(),
                        created,
                        model: model_name.clone(),
                        choices: vec![ChunkChoice {
                            index: 0,
                            delta: ChunkDelta {
                                role: None,
                                content: if chunk.text.is_empty() { None } else { Some(chunk.text) },
                            },
                            finish_reason: None,
                        }],
                        usage: None,
                        prompt_tokens: chunk.prompt_tokens,
                        prompt_processed: chunk.prompt_processed,
                    }).unwrap()));
                }

                // Terminal signal
                yield Ok::<_, std::convert::Infallible>(Event::default().data("[DONE]".to_string()));
            };

            Ok(Sse::new(stream).into_response())
        }
        crate::ActiveEngine::LlamaServer(server_engine) => {
            let server_url = format!("http://127.0.0.1:{}/v1/chat/completions", server_engine.port);
            drop(engine_guard);
            let caps = state
                .active_runtime_caps
                .read()
                .await
                .clone()
                .unwrap_or_else(crate::runtime_types::RuntimeCapabilities::llama_cpp);
            let payload = crate::runtime_process::sanitize_chat_completion_payload(&req_body, &caps, None);
            proxy_json_chat_completion(&server_url, payload, "llama-server").await
        }
        crate::ActiveEngine::Sglang(sglang_engine) => {
            let sglang_url = format!("http://127.0.0.1:{}/v1/chat/completions", sglang_engine.port);
            drop(engine_guard);
            let caps = crate::runtime_types::RuntimeCapabilities::vllm_or_sglang();
            let payload = crate::runtime_process::sanitize_chat_completion_payload(&req_body, &caps, None);
            proxy_json_chat_completion(&sglang_url, payload, "SGLang").await
        }
        crate::ActiveEngine::RuntimeProcess(rp) => {
            let target_url = format!("http://127.0.0.1:{}/v1/chat/completions", rp.port);
            let rt_label = rp.runtime_id.clone();
            drop(engine_guard);
            let caps = state
                .active_runtime_caps
                .read()
                .await
                .clone()
                .unwrap_or_else(crate::runtime_types::RuntimeCapabilities::vllm_or_sglang);
            let payload = crate::runtime_process::sanitize_chat_completion_payload(&req_body, &caps, None);
            proxy_json_chat_completion(&target_url, payload, &rt_label).await
        }
        crate::ActiveEngine::ExternalProxy(ext) => {
            let target_url = ext.completions_url();
            let model_override = ext.model_name.clone();
            let rt_label = ext.runtime_id.clone();
            drop(engine_guard);
            let caps = state
                .active_runtime_caps
                .read()
                .await
                .clone()
                .unwrap_or_else(crate::runtime_types::RuntimeCapabilities::external_openai);
            let payload = crate::runtime_process::sanitize_chat_completion_payload(
                &req_body,
                &caps,
                Some(&model_override),
            );
            proxy_json_chat_completion(&target_url, payload, &rt_label).await
        }
    }
}

async fn proxy_json_chat_completion(
    target_url: &str,
    payload: Vec<u8>,
    runtime_label: &str,
) -> Result<axum::response::Response, (StatusCode, String)> {
    let client = reqwest::Client::new();
    let res = client
        .post(target_url)
        .header("Content-Type", "application/json")
        .body(payload)
        .send()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("Failed to reach {}: {}", runtime_label, e)))?;

    let mut response_builder = axum::response::Response::builder().status(res.status());
    for (k, v) in res.headers() {
        response_builder = response_builder.header(k, v);
    }

    let stream = res.bytes_stream();
    let body = axum::body::Body::from_stream(stream);
    Ok(response_builder.body(body).unwrap())
}

/// GET /v1/models — List all local models + active model
async fn list_models(
    State(state): State<Arc<AppState>>,
) -> Json<ModelsResponse> {
    let models_dir = state.models_dir.clone();
    let local = tokio::task::spawn_blocking(move || models::list_local_models(&models_dir))
        .await
        .unwrap_or_default();
    let active = state.active_model.read().await.clone();

    let data = local
        .into_iter()
        .map(|m| {
            let is_loaded = active
                .as_ref()
                .map(|a| {
                    a == &m.path
                        || a == &m.name
                        || m.relative_path.as_deref() == Some(a.as_str())
                        || m.path.ends_with(a)
                })
                .unwrap_or(false);
            ModelInfo {
                id: m.path.clone(),
                object: "model".to_string(),
                owned_by: "local".to_string(),
                path: Some(m.path),
                relative_path: m.relative_path,
                modality: m.modality,
                component_role: m.component_role,
                size_display: Some(m.size_display),
                size_bytes: Some(m.size_bytes),
                max_context_length: m.max_context_length,
                total_layers: m.total_layers,
                architecture: Some(m.architecture),
                quantization: Some(m.quantization),
                format: m.format,
                loaded: Some(is_loaded),
                name: Some(m.name),
                model_family: Some(models::model_family_as_str(&m.model_family).to_string()),
                reasoning_capabilities: m.reasoning_capabilities,
            }
        })
        .collect();

    Json(ModelsResponse {
        object: "list".to_string(),
        data,
    })
}

struct LoadingResetGuard(Arc<tokio::sync::RwLock<Option<crate::LoadingProgressDto>>>);

impl Drop for LoadingResetGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.0.try_write() {
            *guard = None;
        } else if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let lock = Arc::clone(&self.0);
            handle.spawn(async move {
                *lock.write().await = None;
            });
        }
    }
}

async fn set_loading_stage(
    lock: &Arc<tokio::sync::RwLock<Option<crate::LoadingProgressDto>>>,
    model_id: &str,
    percent: u8,
    stage: &str,
) {
    let mut guard = lock.write().await;
    *guard = Some(crate::LoadingProgressDto {
        model_id: model_id.to_string(),
        percent,
        stage: stage.to_string(),
    });
}

pub(crate) fn resolve_model_path_in_workspace(
    models_dir: &str,
    requested: &str,
    preferred_subfolders: &[&str],
) -> PathBuf {
    let req_trimmed = requested.trim();
    let req_path = PathBuf::from(req_trimmed);
    if req_path.is_absolute() && req_path.exists() {
        return req_path;
    }

    let root = Path::new(models_dir);
    let direct = root.join(req_trimmed);
    if direct.exists() {
        return direct;
    }
    if !req_trimmed.ends_with(".gguf") && !req_trimmed.ends_with(".safetensors") && !req_trimmed.ends_with(".sft") {
        let with_gguf = direct.with_extension("gguf");
        if with_gguf.exists() {
            return with_gguf;
        }
    }

    if let Some(fname) = req_path.file_name() {
        let fname_str = fname.to_string_lossy();
        let root_cand = root.join(fname);
        if root_cand.exists() {
            return root_cand;
        }
        for folder in preferred_subfolders {
            let sub = root.join(folder).join(fname);
            if sub.exists() {
                return sub;
            }
            if !fname_str.ends_with(".gguf") && !fname_str.ends_with(".safetensors") && !fname_str.ends_with(".sft") {
                let sub_gguf = root.join(folder).join(format!("{}.gguf", fname_str));
                if sub_gguf.exists() {
                    return sub_gguf;
                }
            }
        }
    }

    let local = models::list_local_models(models_dir);
    if let Some(m) = local.into_iter().find(|m| {
        m.path == req_trimmed
            || m.relative_path.as_deref() == Some(req_trimmed)
            || m.name == req_trimmed
    }) {
        return PathBuf::from(m.path);
    }

    if req_path.is_absolute() {
        req_path
    } else {
        direct
    }
}

/// GET /v1/models/load/status — Return live model load percentage & stage
async fn load_status(
    State(state): State<Arc<AppState>>,
) -> Json<LoadStatusResponse> {
    let loading = state.loading_model.read().await.clone();
    Json(LoadStatusResponse { loading })
}

/// POST /v1/models/organize — Safely classify and optionally relocate loose root model files
async fn organize_models_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<OrganizeModelsRequest>,
) -> Result<Json<models::OrganizeResult>, (StatusCode, String)> {
    let models_dir = state.models_dir.clone();
    let dry_run = req.dry_run;
    let res = tokio::task::spawn_blocking(move || models::organize_root_models(&models_dir, dry_run))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Organize task panicked: {}", e)))?
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

    if !dry_run && !res.moves.is_empty() {
        let root = Path::new(&state.models_dir);
        let mut active = state.active_model.write().await;
        if let Some(cur) = active.clone() {
            for mv in &res.moves {
                if cur == mv.filename || cur == root.join(&mv.from).to_string_lossy().as_ref() {
                    *active = Some(root.join(&mv.to).to_string_lossy().to_string());
                    break;
                }
            }
        }
        let mut diff = state.active_diffusion.write().await;
        if let Some(cur_diff) = diff.model_path.clone() {
            for mv in &res.moves {
                if cur_diff == mv.filename || cur_diff == root.join(&mv.from).to_string_lossy().as_ref() {
                    diff.model_path = Some(root.join(&mv.to).to_string_lossy().to_string());
                    diff.modality = Some(mv.modality.clone());
                    break;
                }
            }
        }
    }

    Ok(Json(res))
}

/// POST /v1/models/move — Explicitly move/reclassify a model to a modality folder
async fn move_model_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<MoveModelRequest>,
) -> Result<Json<models::MoveModelResult>, (StatusCode, String)> {
    let models_dir = state.models_dir.clone();
    let id_or_path = req.id_or_path.clone();
    let target_modality = req.target_modality.clone();
    let component_role = req.component_role.clone();

    let res = tokio::task::spawn_blocking(move || {
        models::move_model_file(&models_dir, &id_or_path, &target_modality, component_role.as_deref())
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Move task panicked: {}", e)))?
    .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

    let old_abs = Path::new(&state.models_dir).join(&res.from).to_string_lossy().to_string();
    {
        let mut active = state.active_model.write().await;
        if let Some(ref cur) = *active {
            if cur == &old_abs || cur == &res.from || cur == &res.filename {
                *active = Some(res.path.clone());
            }
        }
    }
    {
        let mut diff = state.active_diffusion.write().await;
        if let Some(ref cur_diff) = diff.model_path {
            if cur_diff == &old_abs || cur_diff == &res.from || cur_diff == &res.filename {
                diff.model_path = Some(res.path.clone());
                diff.modality = Some(res.modality.clone());
            }
        }
    }

    Ok(Json(res))
}

/// POST /v1/models/load — Load a .gguf model into GPU/CPU memory
async fn load_model(
    State(state): State<Arc<AppState>>,
    Json(req): Json<LoadRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let res = load_model_internal(&state, req).await?;
    Ok(Json(res))
}

/// Internal implementation of model loading, callable by both POST /v1/models/load and chat_completions auto-swap
pub async fn load_model_internal(
    state: &Arc<AppState>,
    req: LoadRequest,
) -> Result<serde_json::Value, (StatusCode, String)> {
    // Unload existing model first
    {
        let mut engine = state.engine.write().await;
        if let Some(ref mut e) = *engine {
            match e {
                crate::ActiveEngine::Llama(l) => l.unload(),
                crate::ActiveEngine::LlamaServer(s) => s.unload().await,
                crate::ActiveEngine::Sglang(s) => s.unload().await,
                crate::ActiveEngine::RuntimeProcess(rp) => rp.unload().await,
                crate::ActiveEngine::ExternalProxy(_) => {}
            }
        }
        *engine = None;
    }
    *state.active_runtime_id.write().await = None;
    *state.active_runtime_caps.write().await = None;

    let _loading_guard = LoadingResetGuard(Arc::clone(&state.loading_model));
    set_loading_stage(&state.loading_model, &req.model_path, 5, "Resolving runtime & model...").await;

    let hw = hardware::detect();
    let registry = crate::runtime_types::RuntimeRegistry::load();
    let requested_rt = req
        .runtime_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(crate::runtime_paths::normalize_runtime_id);
    let pref_rt = req
        .backend_preference
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|p| {
            let norm = crate::runtime_paths::normalize_runtime_id(p);
            if matches!(
                norm.as_str(),
                "sglang" | "vllm" | "prismml-llama" | "ik-llama" | "ollama" | "lmstudio"
            ) {
                Some(norm)
            } else {
                None
            }
        });
    let mut effective_rt_id = requested_rt
        .clone()
        .or(pref_rt)
        .unwrap_or_else(|| crate::runtime_paths::normalize_runtime_id(&registry.default_runtime_id));
    let is_fv51_req = crate::models_fv51::is_fv51_model_ref(&req.model_path);
    if is_fv51_req && registry.external_endpoints.contains_key("neutrino-vk") {
        effective_rt_id = "neutrino-vk".to_string();
    } else if !is_fv51_req && effective_rt_id == "neutrino-vk" && requested_rt.is_none() {
        effective_rt_id = "llama-cpp".to_string();
    }
    let rt_entry = crate::runtime_catalog::resolve_runtime_entry_sync(&effective_rt_id, &registry);

    // Handle external OpenAI endpoints (Ollama, LM Studio, custom URL) without requiring local files
    if let Some(ref entry) = rt_entry {
        if entry.source_type == "external_url" {
            let endpoint_url = entry
                .endpoint_url
                .clone()
                .unwrap_or_else(|| entry.repo_or_url.clone());
            let mut active_label = req.model_path.trim().to_string();
            let mut proxy_model_name = active_label.clone();
            let mut proxy_ctx_size: Option<u32> = if req.ctx_size > 0 { Some(req.ctx_size) } else { None };
            if effective_rt_id == "neutrino-vk" {
                set_loading_stage(&state.loading_model, &req.model_path, 35, "Starting Neutrino-2 Vulkan server...").await;
                let resolved_mp = {
                    let p = PathBuf::from(req.model_path.trim());
                    if p.is_absolute() && p.exists() {
                        p
                    } else {
                        PathBuf::from(&state.models_dir).join(req.model_path.trim())
                    }
                };
                let launch_opts = crate::models_fv51::NeutrinoLaunchOpts {
                    model_path: resolved_mp.to_string_lossy().to_string(),
                    models_dir: state.models_dir.clone(),
                    alias: Some("neutrino-2".to_string()),
                    ctx_size: if req.ctx_size > 0 { Some(req.ctx_size) } else { Some(131072) },
                    n_batch: if req.n_batch > 0 { Some(req.n_batch) } else { Some(512) },
                    n_ubatch: if req.n_ubatch > 0 { Some(req.n_ubatch.min(1024)) } else { Some(512) },
                    cache_type_k: req.cache_type_k.clone(),
                    cache_type_v: req.cache_type_v.clone(),
                    flash_attn: Some(req.flash_attn),
                    reasoning_mode: req.reasoning_mode.clone(),
                    reasoning_effort: req.reasoning_effort.clone(),
                };
                let live_ctx = crate::models_fv51::ensure_neutrino_server_running(&endpoint_url, Some(&launch_opts))
                    .await
                    .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;
                proxy_ctx_size = live_ctx.or(proxy_ctx_size).or(Some(131072));
                proxy_model_name = "neutrino-2".to_string();
                if let Some(fname) = Path::new(&active_label).file_name().and_then(|s| s.to_str()) {
                    if fname.to_ascii_lowercase().ends_with(".weights") {
                        active_label = fname.to_string();
                    }
                }
            }
            let proxy = crate::runtime_process::ExternalEndpointEngine {
                runtime_id: effective_rt_id.clone(),
                endpoint_url,
                model_name: proxy_model_name,
                ctx_size: proxy_ctx_size,
            };
            {
                let mut state_engine = state.engine.write().await;
                *state_engine = Some(crate::ActiveEngine::ExternalProxy(proxy));
            }
            *state.active_model.write().await = Some(active_label.clone());
            *state.active_runtime_id.write().await = Some(effective_rt_id.clone());
            *state.active_runtime_caps.write().await = Some(entry.capabilities.clone());
            set_loading_stage(&state.loading_model, &req.model_path, 100, "Model ready").await;
            return Ok(serde_json::json!({
                "status": "loaded",
                "model": active_label,
                "runtime_id": effective_rt_id,
                "ctx_size": proxy_ctx_size,
            }));
        }
    }

    let models_dir_clone = state.models_dir.clone();
    let req_model_clone = req.model_path.clone();
    let resolved = tokio::task::spawn_blocking(move || {
        resolve_model_path_in_workspace(
            &models_dir_clone,
            &req_model_clone,
            &[
                "llm",
                "image",
                "video",
                "music",
                "components/vae",
                "components/encoders",
                "components/mmproj",
                "components/loras",
            ],
        )
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Path resolve failed: {}", e)))?;

    let resolved_path = resolved.to_string_lossy().to_string();
    if !resolved.exists() {
        return Err((StatusCode::NOT_FOUND, format!("Model file not found: {}", resolved_path)));
    }

    let rel_for_class = resolved
        .strip_prefix(&state.models_dir)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| resolved_path.clone());
    let resolved_for_meta = resolved.clone();
    let models_root_for_meta = PathBuf::from(&state.models_dir);
    let (detected_modality, _detected_role, detected_family) = tokio::task::spawn_blocking(move || {
        if resolved_for_meta.is_dir() {
            if let Some(hf) = crate::models_hf::detect_hf_model_directory(
                &models_root_for_meta,
                &resolved_for_meta,
                &std::collections::HashMap::new(),
            ) {
                return (
                    hf.modality.unwrap_or_else(|| "llm".to_string()),
                    hf.component_role,
                    hf.model_family,
                );
            }
            if resolved_for_meta.join("model_index.json").is_file() {
                return ("image".to_string(), None, models::ModelFamily::DiffusionFlow);
            }
        }
        let meta = if resolved_for_meta.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("gguf")).unwrap_or(false) {
            models::inspect_gguf_metadata(&resolved_for_meta)
        } else {
            models::inspect_safetensors_metadata(&resolved_for_meta)
        };
        models::classify_model_entry(&rel_for_class, &meta, None)
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Metadata inspect failed: {}", e)))?;

    let effective_modality = req
        .modality
        .as_deref()
        .and_then(models::normalize_modality)
        .unwrap_or(detected_modality.as_str())
        .to_string();

    let is_diffusion = req.model_family.as_deref() == Some("diffusion_flow")
        || matches!(effective_modality.as_str(), "image" | "video" | "music")
        || (req.model_family.is_none() && detected_family == models::ModelFamily::DiffusionFlow);

    if is_diffusion {
        set_loading_stage(&state.loading_model, &req.model_path, 25, "Validating diffusion/video weights...").await;
        let check_path = resolved.clone();
        tokio::task::spawn_blocking(move || std::fs::metadata(&check_path).map(|m| m.len()))
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("File verification failed: {}", e)))?
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Cannot access model file: {}", e)))?;

        set_loading_stage(&state.loading_model, &req.model_path, 65, "Resolving companion components...").await;
        let downloading_files: std::collections::HashSet<String> = {
            let dl = state.active_downloads.read().await;
            dl.values()
                .filter(|d| d.status == "downloading" || d.status == "starting" || d.status == "paused")
                .map(|d| d.model_name.to_lowercase())
                .collect()
        };
        let models_dir_scan = state.models_dir.clone();
        let resolved_scan = resolved.clone();
        let req_clone = req.clone();
        let is_video_mod = effective_modality == "video";
        let _companions = tokio::task::spawn_blocking(move || {
            resolve_pipeline_companions(
                &models_dir_scan,
                &resolved_scan,
                req_clone.vae_path.as_deref(),
                req_clone.clip_path.as_deref(),
                req_clone.t5_path.as_deref(),
                req_clone.lora_path.as_deref(),
                is_video_mod,
                &downloading_files,
            )
        })
        .await;

        set_loading_stage(&state.loading_model, &req.model_path, 90, "Applying pipeline configuration...").await;
        let mut diff = state.active_diffusion.write().await;
        *diff = crate::ActiveDiffusionConfig {
            model_path: Some(resolved_path.clone()),
            modality: Some(effective_modality.clone()),
            steps: req.steps,
            cfg_scale: req.cfg_scale,
            resolution: req.resolution.clone(),
            vae_tiling: req.vae_tiling,
            temporal_tiling: req.temporal_tiling,
            sampler: req.sampler.clone(),
            clip_path: req.clip_path.clone(),
            vae_path: req.vae_path.clone(),
            t5_path: req.t5_path.clone(),
            lora_path: req.lora_path.clone(),
            lora_scale: req.lora_scale,
            video_frames: req.video_frames,
            fps: req.fps,
            flow_shift: req.flow_shift,
            offload_to_cpu: req.offload_to_cpu,
            diffusion_flash_attn: req
                .diffusion_flash_attn
                .as_deref()
                .map(|s| normalize_sd_flash_attn(Some(s)).to_string()),
        };
        let model_name = resolved.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "diffusion".to_string());
        {
            let mut active = state.active_model.write().await;
            *active = Some(resolved_path.clone());
        }
        set_loading_stage(&state.loading_model, &req.model_path, 100, "Model ready").await;
        tracing::info!("🎨 Active {} model configured: {}", effective_modality, resolved_path);
        return Ok(serde_json::json!({
            "status": "loaded",
            "model": model_name,
            "model_family": "diffusion_flow",
            "modality": effective_modality
        }));
    }

    let is_component = req.model_family.as_deref() == Some("pipeline_component")
        || effective_modality == "component"
        || detected_family == models::ModelFamily::PipelineComponent;
    if is_component {
        set_loading_stage(&state.loading_model, &req.model_path, 100, "Component selected").await;
        let model_name = resolved.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "component".to_string());
        {
            let mut active = state.active_model.write().await;
            *active = Some(resolved_path.clone());
        }
        return Ok(serde_json::json!({
            "status": "loaded",
            "model": model_name,
            "model_family": "pipeline_component",
            "modality": "component"
        }));
    }

    let is_python_runtime = effective_rt_id == "vllm"
        || (effective_rt_id == "sglang" && (hw.has_nvidia || requested_rt.is_some()));

    if effective_rt_id == "sglang" && !hw.has_nvidia && requested_rt.is_none() {
        tracing::warn!("SGLang requested but no NVIDIA GPU detected. Falling back to llama.cpp");
    }

    let active_caps = rt_entry
        .as_ref()
        .map(|e| e.capabilities.clone())
        .unwrap_or_else(crate::runtime_types::RuntimeCapabilities::llama_cpp);

    let (name, new_engine) = if is_python_runtime {
        let port = if effective_rt_id == "vllm" { 47992 } else { 47991 };
        set_loading_stage(
            &state.loading_model,
            &req.model_path,
            15,
            &format!("Starting {} runtime server...", effective_rt_id),
        )
        .await;
        let proc_engine = crate::runtime_process::ManagedPythonServer::load(
            &effective_rt_id,
            &resolved_path,
            port,
            req.ctx_size,
            req.tensor_parallel_size,
            req.gpu_memory_utilization,
            Some((Arc::clone(&state.loading_model), req.model_path.clone())),
        )
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let name = proc_engine.model_name.clone();
        (name, crate::ActiveEngine::RuntimeProcess(proc_engine))
    } else {
        let binary_override = rt_entry
            .as_ref()
            .and_then(|e| e.binary_path.as_ref())
            .map(PathBuf::from);
        if effective_rt_id != "llama-cpp" && binary_override.is_none() {
            return Err((
                StatusCode::BAD_REQUEST,
                format!(
                    "Runtime '{}' is not installed. Please install it from Settings -> Inference Runtimes.",
                    effective_rt_id
                ),
            ));
        }

        let use_server = if let Some(pref) = &req.backend_preference {
            let p = pref.to_lowercase();
            if (p == "legacy" || p == "internal") && effective_rt_id == "llama-cpp" && requested_rt.is_none() {
                false
            } else {
                binary_override.is_some() || crate::llama_server::LlamaServerEngine::is_available()
            }
        } else {
            binary_override.is_some() || crate::llama_server::LlamaServerEngine::is_available()
        };

        let no_kv_offload = req.offload_context_to_cpu.unwrap_or_else(|| req.no_kv_offload.unwrap_or(false));
        let ctk = req.cache_type_k.clone().or_else(|| req.kv_quant.clone());
        let ctv = req.cache_type_v.clone().or_else(|| req.kv_quant.clone());
        let inspected_meta = if resolved.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("gguf")).unwrap_or(false) {
            Some(models::inspect_gguf_metadata(&resolved))
        } else {
            None
        };
        let detected_total_layers = inspected_meta.as_ref().and_then(|m| m.total_layers);
        let reasoning_caps = inspected_meta.as_ref().and_then(|m| m.reasoning_capabilities.as_ref());
        let (clamped_reasoning_mode, clamped_reasoning_effort) = crate::reasoning::clamp_load_reasoning_args(
            reasoning_caps,
            req.reasoning_mode.clone(),
            req.reasoning_effort.clone(),
        );
        let n_gpu_layers = if req.n_gpu_layers < 0 || req.n_gpu_layers >= 999 {
            -1
        } else if let Some(total) = detected_total_layers {
            if total > 0 && req.n_gpu_layers as u32 >= total.saturating_sub(1) {
                tracing::info!("Auto-promoting n_gpu_layers {} to -1 (Full GPU) for {}-layer model to avoid slow CPU split", req.n_gpu_layers, total);
                -1
            } else {
                req.n_gpu_layers
            }
        } else {
            req.n_gpu_layers
        };

        if use_server {
            tracing::info!("Using {} ({:?}) for model: {} (no_kv_offload={})", effective_rt_id, binary_override, resolved_path, no_kv_offload);
            set_loading_stage(&state.loading_model, &req.model_path, 8, "Spawning llama-server process...").await;
            let resolved_ple = req.ple_path.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|p| {
                let pb = Path::new(p);
                if pb.is_absolute() {
                    p.to_string()
                } else {
                    resolve_model_path_in_workspace(&state.models_dir, p, &["components/ple", "llm"])
                        .to_string_lossy()
                        .to_string()
                }
            });
            let resolved_draft = req.spec_draft_model.as_deref().map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none")).map(|p| {
                let pb = Path::new(p);
                if pb.is_absolute() {
                    p.to_string()
                } else {
                    resolve_model_path_in_workspace(&state.models_dir, p, &["components/draft", "llm", "components"])
                        .to_string_lossy()
                        .to_string()
                }
            });
            let resolved_mmproj = crate::mmproj::resolve_mmproj_path(
                &state.models_dir,
                &resolved,
                req.mmproj_path.as_deref(),
            );
            if let Some(ref mm) = resolved_mmproj {
                tracing::info!("👁️ Attaching companion Vision Projector (--mmproj): {}", mm);
            }
            let llama_opts = crate::llama_args::LlamaLoadOptions {
                model_path: resolved_path.clone(),
                port: 47995,
                ctx_size: req.ctx_size,
                n_gpu_layers,
                n_threads: req.n_threads,
                n_batch: req.n_batch,
                n_ubatch: req.n_ubatch,
                flash_attn: req.flash_attn,
                use_mmap: req.use_mmap,
                no_kv_offload,
                cache_type_k: ctk.clone(),
                cache_type_v: ctv.clone(),
                lazy_mode: req.lazy_mode.clone(),
                offload_ple_to_cpu: req.offload_ple_to_cpu,
                ple_path: resolved_ple,
                override_tensor: req.override_tensor.clone(),
                speculative_type: req.speculative_type.clone(),
                spec_draft_model: resolved_draft,
                spec_draft_n_gpu_layers: req.spec_draft_n_gpu_layers,
                spec_draft_n_max: req.spec_draft_n_max,
                spec_draft_n_min: req.spec_draft_n_min,
                lookup_cache_path: req.lookup_cache_path.clone(),
                reasoning_mode: clamped_reasoning_mode,
                reasoning_effort: clamped_reasoning_effort,
                reasoning_budget: req.reasoning_budget,
                mmproj_path: resolved_mmproj,
                cache_ram_mib: req.cache_ram_mib,
            };
            let server_engine = crate::llama_server::LlamaServerEngine::load_with_options(
                binary_override,
                llama_opts,
                Some((Arc::clone(&state.loading_model), req.model_path.clone())),
            )
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
            let name = server_engine.model_name.clone();
            (name, crate::ActiveEngine::LlamaServer(server_engine))
        } else {
            let config = EngineConfig {
                model_path: resolved_path.clone(),
                ctx_size: req.ctx_size,
                n_gpu_layers,
                n_threads: req.n_threads,
                n_batch: req.n_batch,
                n_ubatch: req.n_ubatch,
                use_mmap: req.use_mmap,
                flash_attn: req.flash_attn,
                no_kv_offload,
                cache_type_k: ctk.clone(),
                cache_type_v: ctv.clone(),
                ..Default::default()
            };

            set_loading_stage(&state.loading_model, &req.model_path, 25, "Loading GGUF into in-process runtime...").await;
            let in_proc_res = tokio::task::spawn_blocking(move || InferenceEngine::load(config)).await;
            match in_proc_res {
                Ok(Ok(engine)) => {
                    set_loading_stage(&state.loading_model, &req.model_path, 100, "Model ready").await;
                    let name = engine.model_name.clone();
                    (name, crate::ActiveEngine::Llama(engine))
                }
                _ => {
                    tracing::warn!("In-process engine load failed or architecture unsupported. Falling back to upstream llama-server...");
                    set_loading_stage(&state.loading_model, &req.model_path, 10, "Falling back to llama-server...").await;
                    let server_engine = crate::llama_server::LlamaServerEngine::load(
                        &resolved_path,
                        47995,
                        req.ctx_size,
                        n_gpu_layers,
                        req.n_threads,
                        req.n_batch,
                        req.n_ubatch,
                        req.flash_attn,
                        req.use_mmap,
                        no_kv_offload,
                        ctk,
                        ctv,
                        Some((Arc::clone(&state.loading_model), req.model_path.clone())),
                    )
                    .await
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
                    let name = server_engine.model_name.clone();
                    (name, crate::ActiveEngine::LlamaServer(server_engine))
                }
            }
        }
    };

    {
        let mut state_engine = state.engine.write().await;
        *state_engine = Some(new_engine);
    }
    {
        let mut active = state.active_model.write().await;
        *active = Some(resolved_path);
    }
    *state.active_runtime_id.write().await = Some(effective_rt_id.clone());
    *state.active_runtime_caps.write().await = Some(active_caps);

    Ok(serde_json::json!({
        "status": "loaded",
        "model": name,
        "runtime_id": effective_rt_id,
    }))
}

/// POST /v1/models/unload — Free the model from memory
async fn unload_model(
    State(state): State<Arc<AppState>>,
) -> Json<serde_json::Value> {
    let mut engine = state.engine.write().await;
    if let Some(ref mut e) = *engine {
        match e {
            crate::ActiveEngine::Llama(l) => l.unload(),
            crate::ActiveEngine::LlamaServer(s) => s.unload().await,
            crate::ActiveEngine::Sglang(s) => s.unload().await,
            crate::ActiveEngine::RuntimeProcess(rp) => rp.unload().await,
            crate::ActiveEngine::ExternalProxy(_) => {}
        }
    }
    *engine = None;

    let mut active = state.active_model.write().await;
    *active = None;
    *state.active_runtime_id.write().await = None;
    *state.active_runtime_caps.write().await = None;

    {
        let mut diff = state.active_diffusion.write().await;
        *diff = crate::ActiveDiffusionConfig::default();
    }

    Json(serde_json::json!({ "status": "unloaded" }))
}

/// POST /v1/models/clear_kv — Erase active llama-server KV cache slots cleanly
async fn clear_kv_cache(
    State(state): State<Arc<AppState>>,
) -> Json<serde_json::Value> {
    let server_port = {
        let engine = state.engine.read().await;
        match engine.as_ref() {
            Some(crate::ActiveEngine::LlamaServer(s)) => Some(s.port),
            _ => None,
        }
    };

    let mut erased_slots = 0u32;
    if let Some(port) = server_port {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_millis(1200))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        if let Ok(res) = client
            .post(format!("http://127.0.0.1:{}/slots/0?action=erase", port))
            .send()
            .await
        {
            if res.status().is_success() {
                erased_slots = 1;
            }
        }
    }

    Json(serde_json::json!({
        "status": "cleared",
        "erased_slots": erased_slots,
    }))
}

/// GET /v1/system/config — Get current system configurations (HF token, mirror, network concurrency)
async fn get_system_config(
    State(state): State<Arc<AppState>>,
) -> Json<serde_json::Value> {
    let tok = state.hf_token.read().await;
    let mirror = *state.use_mirror.read().await;
    Json(serde_json::json!({
        "hf_token_configured": tok.is_some() && !tok.as_ref().unwrap().trim().is_empty(),
        "use_mirror": mirror,
        "max_connections": 16,
        "disk_cache_mb": 64,
        "preallocation": "falloc",
    }))
}

/// POST /v1/system/config — Update system configurations
async fn update_system_config(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SystemConfigRequest>,
) -> Json<serde_json::Value> {
    if let Some(tok) = req.hf_token {
        let trimmed = tok.trim();
        let val = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
        *state.hf_token.write().await = val;
    }
    if let Some(mirror) = req.use_mirror {
        *state.use_mirror.write().await = mirror;
    }
    let tok = state.hf_token.read().await;
    let mirror = *state.use_mirror.read().await;
    Json(serde_json::json!({
        "status": "updated",
        "hf_token_configured": tok.is_some() && !tok.as_ref().unwrap().trim().is_empty(),
        "use_mirror": mirror,
    }))
}

/// POST /v1/models/download — Download a model from HuggingFace into its routed modality subfolder
async fn download_model(
    State(state): State<Arc<AppState>>,
    Json(req): Json<DownloadRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let url = req.url.clone();
    let hf_token = if req.hf_token.is_some() && !req.hf_token.as_ref().unwrap().trim().is_empty() {
        req.hf_token
    } else {
        state.hf_token.read().await.clone()
    };
    let use_mirror = req.use_mirror.unwrap_or(*state.use_mirror.read().await);

    let route = models::resolve_download_target(
        &url,
        &req.filename,
        req.repo_id.as_deref(),
        req.pipeline_tag.as_deref(),
        req.tags.as_deref(),
        req.modality_hint.as_deref(),
        req.component_role.as_deref(),
        hf_token.as_deref(),
    )
    .await;
    let filename = route.filename.clone();

    // Check if it's already downloading
    if state.active_downloads.read().await.contains_key(&filename) {
        let dl = state.active_downloads.read().await.get(&filename).unwrap().clone();
        if dl.status == "downloading" || dl.status == "starting" {
            return Err((StatusCode::CONFLICT, format!("{} is already downloading", filename)));
        }
    }

    spawn_single_download_task(&state, url.clone(), route.clone(), hf_token.clone(), use_mirror).await;

    // If downloading shard 1 of a split GGUF (-00001-of-0000N.gguf), queue sibling parts 2..=N
    let mut queued_siblings = Vec::new();
    for (sib_url, sib_name) in crate::models_splits::expand_hf_split_siblings(&url, &filename) {
        let already_active = state
            .active_downloads
            .read()
            .await
            .get(&sib_name)
            .map(|d| d.status == "downloading" || d.status == "starting")
            .unwrap_or(false);
        if already_active {
            continue;
        }
        let sib_rel = models::build_relative_path(&route.modality, route.component_role.as_deref(), &sib_name);
        let sib_dest = PathBuf::from(&state.models_dir).join(&sib_rel);
        let sib_aria2 = PathBuf::from(format!("{}.aria2", sib_dest.display()));
        if sib_dest.exists() && !sib_aria2.exists() {
            continue;
        }
        let sib_route = models::DownloadRoutePlan {
            filename: sib_name.clone(),
            relative_path: sib_rel,
            modality: route.modality.clone(),
            component_role: route.component_role.clone(),
            family: route.family.clone(),
            repo_id: route.repo_id.clone(),
            explicit_override: route.explicit_override,
        };
        spawn_single_download_task(&state, sib_url, sib_route, hf_token.clone(), use_mirror).await;
        queued_siblings.push(sib_name);
    }

    Ok(Json(serde_json::json!({
        "status": "started",
        "filename": filename,
        "relative_path": route.relative_path,
        "modality": route.modality,
        "queued_siblings": queued_siblings,
    })))
}

async fn spawn_single_download_task(
    state: &Arc<AppState>,
    url: String,
    route: models::DownloadRoutePlan,
    hf_token: Option<String>,
    use_mirror: bool,
) {
    let filename = route.filename.clone();
    state.download_urls.write().await.insert(filename.clone(), url.clone());

    let initial_progress = crate::models::DownloadProgress {
        model_name: filename.clone(),
        downloaded_bytes: 0,
        total_bytes: 0,
        percent: 0.0,
        speed_bytes_per_sec: None,
        speed_display: None,
        eta_seconds: None,
        status: "starting".to_string(),
        url: Some(url.clone()),
        relative_path: Some(route.relative_path.clone()),
        modality: Some(route.modality.clone()),
    };

    state.active_downloads.write().await.insert(filename.clone(), initial_progress.clone());
    let (tx, mut rx) = tokio::sync::watch::channel(initial_progress);

    let state_clone = Arc::clone(state);
    let filename_clone = filename.clone();
    tokio::spawn(async move {
        while rx.changed().await.is_ok() {
            let progress = rx.borrow().clone();
            state_clone.active_downloads.write().await.insert(filename_clone.clone(), progress);
        }
    });

    let models_dir = state.models_dir.clone();
    let filename_for_task = filename.clone();
    let state_clone2 = Arc::clone(state);
    let url_for_task = url.clone();
    let route_for_task = route.clone();

    let task = tokio::spawn(async move {
        match models::download_model(
            &url,
            &models_dir,
            &route_for_task,
            hf_token.as_deref(),
            use_mirror,
            Some(tx),
        )
        .await
        {
            Ok(_) => {
                if let Some(dl) = state_clone2.active_downloads.write().await.get_mut(&filename_for_task) {
                    dl.status = "finished".to_string();
                    dl.percent = 100.0;
                }
                state_clone2.download_tasks.write().await.remove(&filename_for_task);
            }
            Err(e) => {
                let mut map = state_clone2.active_downloads.write().await;
                if let Some(dl) = map.get_mut(&filename_for_task) {
                    dl.status = format!("error: {}", e);
                } else {
                    map.insert(
                        filename_for_task.clone(),
                        crate::models::DownloadProgress {
                            model_name: filename_for_task.clone(),
                            downloaded_bytes: 0,
                            total_bytes: 0,
                            percent: 0.0,
                            speed_bytes_per_sec: None,
                            speed_display: None,
                            eta_seconds: None,
                            status: format!("error: {}", e),
                            url: Some(url_for_task),
                            relative_path: Some(route_for_task.relative_path.clone()),
                            modality: Some(route_for_task.modality.clone()),
                        },
                    );
                }
                state_clone2.download_tasks.write().await.remove(&filename_for_task);
            }
        }
    });

    state.download_tasks.write().await.insert(filename, task.abort_handle());
}

#[derive(Debug, Deserialize)]
struct DownloadControlRequest {
    filename: String,
    action: String, // "pause" | "retry" | "delete"
    #[serde(default)]
    url: Option<String>,
}

/// POST /v1/models/downloads/control — Control active downloads (pause, retry, delete)
async fn control_download(
    State(state): State<Arc<AppState>>,
    Json(req): Json<DownloadControlRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let raw_filename = req.filename;
    let filename = Path::new(&raw_filename)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| raw_filename.clone());
    let action = req.action.to_lowercase();

    match action.as_str() {
        "pause" => {
            if let Some(handle) = state.download_tasks.write().await.remove(&filename) {
                handle.abort();
            }
            if let Some(dl) = state.active_downloads.write().await.get_mut(&filename) {
                dl.status = "paused".to_string();
                dl.speed_display = None;
                dl.speed_bytes_per_sec = None;
                dl.eta_seconds = None;
            }
            models::update_manifest_entry(&state.models_dir, &filename, "", 0, "paused");
            Ok(Json(serde_json::json!({ "status": "paused", "filename": filename })))
        }
        "retry" | "resume" => {
            let manifest = models::load_manifest(&state.models_dir);
            let direct_rec = manifest
                .get(&filename)
                .or_else(|| manifest.get(&raw_filename));
            let sibling_derived = if direct_rec.is_none() {
                crate::models_splits::resolve_split_sibling_record(&manifest, &filename)
            } else {
                None
            };
            let manifest_rec = direct_rec.or_else(|| sibling_derived.as_ref().map(|(_, r)| *r));

            let mut url_opt = req.url.clone();
            if url_opt.is_none() {
                url_opt = state.download_urls.read().await.get(&filename).cloned();
            }
            if url_opt.is_none() {
                if let Some((derived_url, _)) = &sibling_derived {
                    url_opt = Some(derived_url.clone());
                } else if let Some(rec) = manifest_rec {
                    url_opt = Some(rec.url.clone());
                }
            }
            if let Some(url) = url_opt {
                state.download_urls.write().await.insert(filename.clone(), url.clone());
                if let Some(handle) = state.download_tasks.write().await.remove(&filename) {
                    handle.abort();
                }

                let hf_token = state.hf_token.read().await.clone();
                let use_mirror = *state.use_mirror.read().await;

                let route = if let Some(rec) = manifest_rec {
                    if let (Some(rp), Some(mod_str)) = (&rec.relative_path, &rec.modality) {
                        if !rp.is_empty() && !mod_str.is_empty() {
                            let fam = match rec.family.as_deref() {
                                Some("diffusion_flow") => models::ModelFamily::DiffusionFlow,
                                Some("autoregressive_image") => models::ModelFamily::AutoregressiveImage,
                                Some("pipeline_component") => models::ModelFamily::PipelineComponent,
                                _ => models::ModelFamily::TextLlm,
                            };
                            let role = if mod_str == "component" {
                                Some(models::infer_component_role(rp, "").to_string())
                            } else {
                                None
                            };
                            let target_rel = if direct_rec.is_some() {
                                rp.clone()
                            } else {
                                models::build_relative_path(mod_str, role.as_deref(), &filename)
                            };
                            models::DownloadRoutePlan {
                                filename: filename.clone(),
                                relative_path: target_rel,
                                modality: mod_str.clone(),
                                component_role: role,
                                family: fam,
                                repo_id: rec.repo_id.clone(),
                                explicit_override: false,
                            }
                        } else {
                            models::resolve_download_target(
                                &url,
                                &filename,
                                rec.repo_id.as_deref(),
                                None,
                                None,
                                None,
                                None,
                                hf_token.as_deref(),
                            )
                            .await
                        }
                    } else {
                        models::resolve_download_target(
                            &url,
                            &filename,
                            rec.repo_id.as_deref(),
                            None,
                            None,
                            None,
                            None,
                            hf_token.as_deref(),
                        )
                        .await
                    }
                } else {
                    models::resolve_download_target(
                        &url,
                        &raw_filename,
                        None,
                        None,
                        None,
                        None,
                        None,
                        hf_token.as_deref(),
                    )
                    .await
                };

                let dest_path = models::resolve_download_file_path(&state.models_dir, &raw_filename, manifest_rec);
                let existing_size = if dest_path.exists() {
                    tokio::fs::metadata(&dest_path).await.map(|m| m.len()).unwrap_or(0)
                } else {
                    0
                };

                let (tx, mut rx) = tokio::sync::watch::channel(crate::models::DownloadProgress {
                    model_name: filename.clone(),
                    downloaded_bytes: existing_size,
                    total_bytes: 0,
                    percent: 0.0,
                    speed_bytes_per_sec: None,
                    speed_display: None,
                    eta_seconds: None,
                    status: "downloading".to_string(),
                    url: Some(url.clone()),
                    relative_path: Some(route.relative_path.clone()),
                    modality: Some(route.modality.clone()),
                });

                let state_clone = Arc::clone(&state);
                let filename_clone = filename.clone();
                tokio::spawn(async move {
                    while rx.changed().await.is_ok() {
                        let progress = rx.borrow().clone();
                        state_clone.active_downloads.write().await.insert(filename_clone.clone(), progress);
                    }
                });

                let models_dir = state.models_dir.clone();
                let filename_for_task = filename.clone();
                let state_clone2 = Arc::clone(&state);
                let route_for_task = route.clone();
                let hf_token_for_task = hf_token.clone();

                let task = tokio::spawn(async move {
                    match models::download_model(
                        &url,
                        &models_dir,
                        &route_for_task,
                        hf_token_for_task.as_deref(),
                        use_mirror,
                        Some(tx),
                    )
                    .await
                    {
                        Ok(_) => {
                            if let Some(dl) = state_clone2.active_downloads.write().await.get_mut(&filename_for_task) {
                                dl.status = "finished".to_string();
                                dl.percent = 100.0;
                            }
                            state_clone2.download_tasks.write().await.remove(&filename_for_task);
                        }
                        Err(e) => {
                            if let Some(dl) = state_clone2.active_downloads.write().await.get_mut(&filename_for_task) {
                                dl.status = format!("error: {}", e);
                            }
                            state_clone2.download_tasks.write().await.remove(&filename_for_task);
                        }
                    }
                });

                state.download_tasks.write().await.insert(filename.clone(), task.abort_handle());
                Ok(Json(serde_json::json!({
                    "status": "resumed",
                    "filename": filename,
                    "relative_path": route.relative_path,
                    "modality": route.modality
                })))
            } else {
                Err((StatusCode::NOT_FOUND, format!("No URL cached or found in manifest for {}", filename)))
            }
        }
        "delete" | "cancel" => {
            if let Some(handle) = state.download_tasks.write().await.remove(&filename) {
                handle.abort();
            }
            state.active_downloads.write().await.remove(&filename);
            state.download_urls.write().await.remove(&filename);

            let manifest = models::load_manifest(&state.models_dir);
            let manifest_rec = manifest
                .get(&filename)
                .or_else(|| manifest.get(&raw_filename));

            let file_path = models::resolve_download_file_path(&state.models_dir, &raw_filename, manifest_rec);
            if file_path.exists() {
                let _ = tokio::fs::remove_file(&file_path).await;
            }
            let aria2_file = PathBuf::from(format!("{}.aria2", file_path.display()));
            if aria2_file.exists() {
                let _ = tokio::fs::remove_file(&aria2_file).await;
            }

            // Also clean any stray root file/sidecar if manifest pointed elsewhere
            let root_file = std::path::PathBuf::from(&state.models_dir).join(&filename);
            if root_file != file_path {
                if root_file.exists() {
                    let _ = tokio::fs::remove_file(&root_file).await;
                }
                let root_aria2 = PathBuf::from(format!("{}.aria2", root_file.display()));
                if root_aria2.exists() {
                    let _ = tokio::fs::remove_file(&root_aria2).await;
                }
            }

            models::remove_manifest_entry(&state.models_dir, &filename);

            Ok(Json(serde_json::json!({ "status": "deleted", "filename": filename })))
        }
        _ => Err((StatusCode::BAD_REQUEST, format!("Unknown action '{}'. Use pause, retry, or delete", action)))
    }
}

/// GET /v1/models/downloads — Get active and paused/resumable downloads
async fn active_downloads(
    State(state): State<Arc<AppState>>,
) -> Json<serde_json::Value> {
    let mut merged: std::collections::HashMap<String, crate::models::DownloadProgress> = {
        let downloads = state.active_downloads.read().await;
        downloads.clone()
    };

    let models_dir = state.models_dir.clone();
    if let Ok(orphans) = tokio::task::spawn_blocking(move || {
        let manifest = models::load_manifest(&models_dir);
        crate::models_splits::discover_resumable_aria2_downloads(&models_dir, &manifest)
    })
    .await
    {
        for orphan in orphans {
            merged.entry(orphan.model_name.clone()).or_insert(orphan);
        }
    }

    let mut list: Vec<_> = merged.into_values().collect();
    list.sort_by(|a, b| a.model_name.cmp(&b.model_name));
    Json(serde_json::json!({ "downloads": list }))
}

/// GET /v1/models/search?q=qwen&page=0 — Search HuggingFace for GGUF models
async fn search_models(
    Query(params): Query<SearchQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let results = models::search_huggingface(&params.q)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;

    // Implement pagination (10 per page)
    let page = params.page.unwrap_or(0);
    let start = page * 10;
    
    let paged_results = if start < results.len() {
        results.into_iter().skip(start).take(10).collect::<Vec<_>>()
    } else {
        vec![]
    };

    Ok(Json(serde_json::json!({
        "results": paged_results,
    })))
}

/// GET /v1/models/tree?repo=TheBloke/Llama-2-7B-Chat-GGUF
async fn repo_tree(
    Query(params): Query<RepoTreeQuery>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    let files = models::fetch_repo_tree(&params.repo)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e))?;

    Ok(Json(serde_json::json!({
        "files": files,
    })))
}

/// GET /v1/health — System health and hardware info
async fn health_check(
    State(state): State<Arc<AppState>>,
) -> Json<HealthResponse> {
    let metrics = hardware::get_live_metrics();
    let active = state.active_model.read().await.clone();
    let engine_guard = state.engine.read().await;
    let ctx_size = match engine_guard.as_ref() {
        Some(crate::ActiveEngine::Llama(l)) => Some(l.ctx_size),
        Some(crate::ActiveEngine::LlamaServer(s)) => Some(s.ctx_size),
        Some(crate::ActiveEngine::RuntimeProcess(rp)) => Some(rp.ctx_size),
        Some(crate::ActiveEngine::ExternalProxy(ep)) => ep.ctx_size,
        _ => None,
    };
    drop(engine_guard);

    let diff_guard = state.active_diffusion.read().await;
    let active_diffusion = diff_guard.model_path.as_ref().map(|p| {
        ActiveDiffusionConfigDto {
            model_path: Some(p.clone()),
            modality: diff_guard.modality.clone(),
            resolution: diff_guard.resolution.clone(),
            steps: diff_guard.steps,
            cfg_scale: diff_guard.cfg_scale,
            sampler: diff_guard.sampler.clone(),
            video_frames: diff_guard.video_frames,
            fps: diff_guard.fps,
            flow_shift: diff_guard.flow_shift,
            vae_tiling: diff_guard.vae_tiling,
            temporal_tiling: diff_guard.temporal_tiling,
            offload_to_cpu: diff_guard.offload_to_cpu,
            diffusion_flash_attn: diff_guard.diffusion_flash_attn.clone(),
        }
    });
    drop(diff_guard);

    let loading_model = state.loading_model.read().await.clone();
    let active_reasoning_capabilities = active.as_deref().and_then(|p| {
        if crate::models_fv51::is_fv51_model_ref(p) {
            Some(crate::models_fv51::default_fv51_reasoning_capabilities())
        } else {
            models::get_cached_reasoning_capabilities(std::path::Path::new(p))
        }
    });

    Json(HealthResponse {
        status: "ok".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        hardware: HardwareSummary {
            cpu: metrics.cpu_name,
            cpu_threads: metrics.cpu_threads,
            memory_gb: metrics.total_memory_gb,
            used_memory_gb: metrics.used_memory_gb,
            available_memory_gb: metrics.available_memory_gb,
            memory_percent: metrics.memory_percent,
            cpu_temp: metrics.cpu_temp,
            gpu_temp: metrics.gpu_temp,
            max_temp: metrics.max_temp,
            is_thermal_throttled: metrics.is_thermal_throttled,
            gpu: metrics.gpu_description,
            recommended_backend: metrics.backend_recommendation,
            vram_total_mb: metrics.vram_total_mb,
            vram_used_mb: metrics.vram_used_mb,
            vram_free_mb: metrics.vram_free_mb,
            unified_memory: metrics.unified_memory,
        },
        active_model: active.map(|p| {
            std::path::Path::new(&p)
                .file_name()
                .map(|f| f.to_string_lossy().to_string())
                .unwrap_or(p)
        }),
        ctx_size,
        active_reasoning_capabilities,
        active_diffusion,
        loading_model,
    })
}

// =============================================================================
// Helpers
// =============================================================================

/// Build a multi-turn text prompt from OpenAI chat messages with full tool call & response preservation
/// applying exact native ChatML (<|im_start|>), Llama-3 (<|start_header_id|>), or Gemma templates.
fn build_prompt(messages: &[ChatMessage], model_name: &str) -> String {
    let lower_name = model_name.to_lowercase();
    let is_llama3 = lower_name.contains("llama-3") || lower_name.contains("llama3");
    let is_gemma = lower_name.contains("gemma");
    let is_phi = lower_name.contains("phi");

    let mut prompt = String::new();

    if is_llama3 {
        // Llama 3 / 3.1 / 3.2 format
        for msg in messages {
            let text = extract_msg_text(msg);
            let role = match msg.role.as_str() {
                "system" => "system",
                "assistant" => "assistant",
                "tool" => "user",
                _ => "user",
            };
            prompt.push_str(&format!("<|start_header_id|>{}<|end_header_id|>\n\n{}<|eot_id|>", role, text));
        }
        prompt.push_str("<|start_header_id|>assistant<|end_header_id|>\n\n");
    } else if is_gemma {
        // Gemma 2 format
        for msg in messages {
            let text = extract_msg_text(msg);
            let role = match msg.role.as_str() {
                "system" | "user" | "tool" => "user",
                _ => "model",
            };
            prompt.push_str(&format!("<start_of_turn>{}\n{}<end_of_turn>\n", role, text));
        }
        prompt.push_str("<start_of_turn>model\n");
    } else if is_phi {
        // Phi-3 / Phi-4 format
        for msg in messages {
            let text = extract_msg_text(msg);
            let role = match msg.role.as_str() {
                "system" => "system",
                "assistant" => "assistant",
                _ => "user",
            };
            prompt.push_str(&format!("<|{}|>\n{}<|end|>\n", role, text));
        }
        prompt.push_str("<|assistant|>\n");
    } else {
        // ChatML format (Qwen 2.5 / DeepSeek / Yi / Standard Open-Source)
        for msg in messages {
            let text = extract_msg_text(msg);
            let role = match msg.role.as_str() {
                "system" => "system",
                "assistant" => "assistant",
                "tool" => "user",
                _ => "user",
            };
            prompt.push_str(&format!("<|im_start|>{}\n{}<|im_end|>\n", role, text));
        }
        prompt.push_str("<|im_start|>assistant\n");
    }

    prompt
}

fn extract_msg_text(msg: &ChatMessage) -> String {
    let mut text = match &msg.content {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(v) => serde_json::to_string(v).unwrap_or_default(),
        None => String::new(),
    };

    if let Some(serde_json::Value::Array(tcs)) = &msg.tool_calls {
        for tc in tcs {
            if let Some(func) = tc.get("function") {
                let name = func.get("name").and_then(|n| n.as_str()).unwrap_or("tool");
                let args = func.get("arguments").and_then(|a| a.as_str()).unwrap_or("{}");
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str(&format!("<call:{}({})>", name, args));
            }
        }
    }

    if msg.role == "tool" {
        let name = msg.name.as_deref().unwrap_or("tool");
        text = format!("[Tool Output for {}]:\n{}", name, text);
    }

    text
}

/// Generate a simple pseudo-UUID for request IDs.
fn uuid_v4() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{:032x}", nanos)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_load_request_preserves_llm_flash_attn_and_diffusion_flash_attn() {
        let json = r#"{
            "modelId": "video/Wan2.2.gguf",
            "flashAttn": false,
            "diffusionFlashAttn": "on"
        }"#;
        let req: LoadRequest = serde_json::from_str(json).expect("LoadRequest should parse");
        assert!(!req.flash_attn);
        assert_eq!(req.diffusion_flash_attn.as_deref(), Some("on"));
    }

    #[test]
    fn test_load_request_parses_runtime_id_tp_and_gpu_mem_util() {
        let json = r#"{
            "modelId": "llm/Qwen3-8B",
            "runtimeId": "vllm",
            "tensorParallelSize": 2,
            "gpuMemoryUtilization": 0.9,
            "lazyMode": "on",
            "offloadPleToCpu": true,
            "plePath": "components/ple/engram.gguf_file",
            "overrideTensor": "per_layer_token_embd=CPU",
            "speculativeType": "draft-mtp",
            "specDraftNMax": 3,
            "specDraftNMin": 0,
            "lookupCachePath": "/tmp/lcd.bin"
        }"#;
        let req: LoadRequest = serde_json::from_str(json).expect("LoadRequest should parse");
        assert_eq!(req.runtime_id.as_deref(), Some("vllm"));
        assert_eq!(req.tensor_parallel_size, Some(2));
        assert_eq!(req.gpu_memory_utilization, Some(0.9));
        assert_eq!(req.lazy_mode.as_deref(), Some("on"));
        assert_eq!(req.offload_ple_to_cpu, Some(true));
        assert_eq!(req.ple_path.as_deref(), Some("components/ple/engram.gguf_file"));
        assert_eq!(req.override_tensor.as_deref(), Some("per_layer_token_embd=CPU"));
        assert_eq!(req.speculative_type.as_deref(), Some("draft-mtp"));
        assert_eq!(req.spec_draft_n_max, Some(3));
        assert_eq!(req.spec_draft_n_min, Some(0));
        assert_eq!(req.lookup_cache_path.as_deref(), Some("/tmp/lcd.bin"));
    }
}
