// =============================================================================
// Runtime Catalog & Registry Data Types
// =============================================================================

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RuntimeCapabilities {
    pub supports_ngl: bool,
    pub supports_kv_quant: bool,
    pub supports_flash_attn: bool,
    pub supports_mmap: bool,
    pub supports_no_kv_offload: bool,
    pub supports_batch: bool,
    pub supports_repeat_penalty: bool,
    pub supports_timings: bool,
    pub supports_tp: bool,
    pub supports_gpu_mem_util: bool,
    #[serde(default)]
    pub supports_ple: bool,
    #[serde(default)]
    pub supports_speculative: bool,
}

impl RuntimeCapabilities {
    pub fn llama_cpp() -> Self {
        Self {
            supports_ngl: true,
            supports_kv_quant: true,
            supports_flash_attn: true,
            supports_mmap: true,
            supports_no_kv_offload: true,
            supports_batch: true,
            supports_repeat_penalty: true,
            supports_timings: true,
            supports_tp: false,
            supports_gpu_mem_util: false,
            supports_ple: true,
            supports_speculative: true,
        }
    }

    pub fn vllm_or_sglang() -> Self {
        Self {
            supports_ngl: false,
            supports_kv_quant: false,
            supports_flash_attn: false,
            supports_mmap: false,
            supports_no_kv_offload: false,
            supports_batch: false,
            supports_repeat_penalty: false,
            supports_timings: false,
            supports_tp: true,
            supports_gpu_mem_util: true,
            supports_ple: false,
            supports_speculative: false,
        }
    }

    pub fn external_openai() -> Self {
        Self {
            supports_ngl: false,
            supports_kv_quant: false,
            supports_flash_attn: false,
            supports_mmap: false,
            supports_no_kv_offload: false,
            supports_batch: false,
            supports_repeat_penalty: false,
            supports_timings: false,
            supports_tp: false,
            supports_gpu_mem_util: false,
            supports_ple: false,
            supports_speculative: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeInstallState {
    pub status: String,
    pub percent: u8,
    pub message: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeCatalogEntry {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub repo_or_url: String,
    pub description: String,
    pub source_type: String,
    pub backends: Vec<String>,
    pub selected_backend: Option<String>,
    pub installed: bool,
    pub installed_backends: Vec<String>,
    pub active_version: Option<String>,
    pub binary_path: Option<String>,
    pub endpoint_url: Option<String>,
    pub supported_formats: Vec<String>,
    pub recommended_for_hardware: bool,
    pub capabilities: RuntimeCapabilities,
    pub install_state: Option<RuntimeInstallState>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DetectedHardwareDto {
    pub gpu: String,
    pub backend_recommendation: String,
    pub has_nvidia: bool,
    pub unified_memory: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimesListResponse {
    pub default_runtime_id: String,
    pub active_runtime_id: Option<String>,
    pub detected_hardware: DetectedHardwareDto,
    pub runtimes: Vec<RuntimeCatalogEntry>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct InstallRuntimeRequest {
    pub runtime_id: String,
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub release_tag: Option<String>,
    #[serde(default)]
    pub download_url: Option<String>,
    #[serde(default)]
    pub endpoint_url: Option<String>,
    #[serde(default)]
    pub custom_name: Option<String>,
    #[serde(default)]
    pub local_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SelectRuntimeRequest {
    pub runtime_id: String,
    #[serde(default)]
    pub backend: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RemoveRuntimeRequest {
    pub runtime_id: String,
    #[serde(default)]
    pub backend: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeActionResponse {
    pub success: bool,
    pub runtime_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub binary_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endpoint_url: Option<String>,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime: Option<RuntimeCatalogEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ExternalEndpointRecord {
    pub id: String,
    pub name: String,
    pub endpoint_url: String,
    #[serde(default = "default_external_kind")]
    pub kind: String,
    #[serde(default)]
    pub supported_formats: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalBinaryRecord {
    pub id: String,
    pub name: String,
    pub binary_path: String,
    #[serde(default = "default_llama_kind")]
    pub kind: String,
    #[serde(default)]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomReleaseRecord {
    pub id: String,
    pub name: String,
    pub repo_or_url: String,
    #[serde(default = "default_custom_backend")]
    pub backend: String,
}

fn default_external_kind() -> String { "external_openai".to_string() }
fn default_llama_kind() -> String { "llama_cpp".to_string() }
fn default_custom_backend() -> String { "custom".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeRegistry {
    #[serde(default = "default_runtime_id")]
    pub default_runtime_id: String,
    #[serde(default)]
    pub selected_backends: HashMap<String, String>,
    #[serde(default)]
    pub versions: HashMap<String, String>,
    #[serde(default)]
    pub external_endpoints: HashMap<String, ExternalEndpointRecord>,
    #[serde(default)]
    pub local_binaries: HashMap<String, LocalBinaryRecord>,
    #[serde(default)]
    pub custom_releases: HashMap<String, CustomReleaseRecord>,
}

fn default_runtime_id() -> String { "llama-cpp".to_string() }

impl Default for RuntimeRegistry {
    fn default() -> Self {
        Self {
            default_runtime_id: default_runtime_id(),
            selected_backends: HashMap::new(),
            versions: HashMap::new(),
            external_endpoints: HashMap::new(),
            local_binaries: HashMap::new(),
            custom_releases: HashMap::new(),
        }
    }
}

impl RuntimeRegistry {
    pub fn default_path() -> Option<PathBuf> {
        let home = std::env::var("HOME")
            .ok()
            .or_else(|| std::env::var("USERPROFILE").ok())?;
        Some(PathBuf::from(home).join(".exovon").join("runtimes.json"))
    }

    pub fn load() -> Self {
        if let Some(p) = Self::default_path() {
            Self::load_from_path(&p)
        } else {
            Self::default()
        }
    }

    pub fn load_from_path(path: &Path) -> Self {
        if let Ok(raw) = std::fs::read_to_string(path) {
            if let Ok(parsed) = serde_json::from_str::<RuntimeRegistry>(&raw) {
                return parsed;
            }
        }
        Self::default()
    }

    pub fn save(&self) -> Result<(), String> {
        let p = Self::default_path()
            .ok_or_else(|| "Unable to determine HOME directory for runtimes.json".to_string())?;
        self.save_to_path(&p)
    }

    pub fn save_to_path(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create {}: {}", parent.display(), e))?;
        }
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Failed to serialize runtimes.json: {}", e))?;
        std::fs::write(path, json)
            .map_err(|e| format!("Failed to write {}: {}", path.display(), e))
    }

    pub fn version_key(runtime_id: &str, backend: Option<&str>) -> String {
        match backend {
            Some(b) if !b.is_empty() => format!("{}:{}", runtime_id, b),
            _ => runtime_id.to_string(),
        }
    }
}
