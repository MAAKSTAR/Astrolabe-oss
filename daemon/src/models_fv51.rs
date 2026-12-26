// =============================================================================
// Fermion FV51 (.weights) Model Detection & Auto-Launch Support
// =============================================================================
// Discovers local `FV51MAC1` (.weights) models such as Neutrino-2 inside the
// configured models directory and automatically ensures the local `neutrino-vk`
// OpenAI-compatible server is running when selected in Astrolabe IDE.
// =============================================================================

use std::io::Read;
use std::path::Path;
use std::time::Duration;

use crate::models::{GgufMeta, ModelFamily};

const FV51_MAGIC: &[u8; 8] = b"FV51MAC1";

/// Returns true if `path` has a `.weights` extension and starts with `FV51MAC1`.
pub fn is_fv51_file(path: &Path) -> bool {
    let is_weights = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("weights"))
        .unwrap_or(false);
    if !is_weights {
        return false;
    }
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 8];
    if f.read_exact(&mut magic).is_err() {
        return false;
    }
    &magic == FV51_MAGIC
}

/// Returns true if a model identifier/path string refers to a `.weights` FV51 model.
pub fn is_fv51_model_ref(model_ref: &str) -> bool {
    let l = model_ref.trim().to_ascii_lowercase();
    l.ends_with(".weights") || l == "neutrino-2"
}

/// Supported reasoning modes & effort levels for FV51 / Neutrino-2 native runtimes.
pub fn default_fv51_reasoning_capabilities() -> crate::reasoning::ReasoningCapabilities {
    crate::reasoning::ReasoningCapabilities {
        supported: true,
        can_toggle: true,
        default_enabled: true,
        modes: vec!["auto".to_string(), "on".to_string(), "off".to_string()],
        efforts: vec![
            "auto".to_string(),
            "minimal".to_string(),
            "low".to_string(),
            "medium".to_string(),
            "high".to_string(),
            "xhigh".to_string(),
            "max".to_string(),
        ],
        default_effort: Some("medium".to_string()),
        disable_via_effort: Some("none".to_string()),
        source: "fv51_native".to_string(),
    }
}

/// Inspect an `FV51MAC1` `.weights` file and optional sibling `config.json`.
pub fn inspect_fv51_metadata(path: &Path) -> GgufMeta {
    let mut meta = GgufMeta {
        max_context_length: Some(131072),
        total_layers: None,
        architecture: "neutrino2".to_string(),
        quantization: "FV51 VQ".to_string(),
        general_type: Some("llm".to_string()),
        general_name: path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string()),
        model_family: ModelFamily::TextLlm,
        reasoning_capabilities: Some(default_fv51_reasoning_capabilities()),
    };

    if let Some(parent) = path.parent() {
        let cfg_path = parent.join("config.json");
        if let Ok(raw) = std::fs::read_to_string(cfg_path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(mt) = val.get("model_type").and_then(|v| v.as_str()) {
                    meta.architecture = mt.to_string();
                }
                if let Some(ctx) = val.get("max_position_embeddings").and_then(|v| v.as_u64()) {
                    meta.max_context_length = Some(ctx as u32);
                }
                if let Some(nl) = val.get("num_hidden_layers").and_then(|v| v.as_u64()) {
                    meta.total_layers = Some(nl as u32);
                }
            }
        }
    }
    meta
}

/// Launch parameters forwarded as llama.cpp-style CLI flags to `neutrino-vk`.
#[derive(Debug, Clone, Default)]
pub struct NeutrinoLaunchOpts {
    pub model_path: String,
    pub models_dir: String,
    pub alias: Option<String>,
    pub ctx_size: Option<u32>,
    pub n_batch: Option<u32>,
    pub n_ubatch: Option<u32>,
    pub cache_type_k: Option<String>,
    pub cache_type_v: Option<String>,
    pub flash_attn: Option<bool>,
    pub reasoning_mode: Option<String>,
    pub reasoning_effort: Option<String>,
}

fn find_neutrino_binary() -> Option<std::path::PathBuf> {
    if let Ok(env_bin) = std::env::var("NEUTRINO_VK_BIN") {
        let p = std::path::PathBuf::from(env_bin);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(env_bin) = std::env::var("NEUTRALINO_VK_BIN") {
        let p = std::path::PathBuf::from(env_bin);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        for rel in [
            ".local/share/neutrino-vk/neutrino-vk",
            ".local/share/neutralino-vk/bin/neutralino-vk",
            ".local/bin/neutrino-vk",
            ".local/bin/neutralino-vk",
        ] {
            let p = Path::new(&home).join(rel);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in ["neutrino-vk", "neutralino-vk"] {
                let cand = dir.join(name);
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
    }
    None
}

fn find_fv51_draft_model(model_path: &str, model_dir: Option<&str>) -> Option<String> {
    let mut dirs = Vec::new();
    if let Some(md) = model_dir {
        dirs.push(Path::new(md).to_path_buf());
    }
    if let Some(parent) = Path::new(model_path).parent() {
        dirs.push(parent.to_path_buf());
    }
    for dir in dirs {
        let exact = dir.join("neutrino-2-draft-mac.weights");
        if exact.is_file() {
            return Some(exact.to_string_lossy().to_string());
        }
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                let name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if p.is_file() && name.contains("draft") && name.ends_with(".weights") {
                    return Some(p.to_string_lossy().to_string());
                }
            }
        }
    }
    None
}

fn parse_host_port(endpoint_url: &str) -> (String, u16) {
    let stripped = endpoint_url
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://");
    let host_port = stripped.split('/').next().unwrap_or("127.0.0.1:47995");
    if let Some((h, p)) = host_port.rsplit_once(':') {
        if let Ok(port) = p.parse::<u16>() {
            return (h.to_string(), port);
        }
    }
    ("127.0.0.1".to_string(), 47995)
}

fn resolve_fv51_model_dir(model_path: &str, models_dir: &str) -> Option<String> {
    let mp = Path::new(model_path);
    if let Some(parent) = mp.parent() {
        if parent.join("tokenizer.json").is_file() {
            return Some(parent.to_string_lossy().to_string());
        }
        if let Some(gp) = parent.parent() {
            let sib = gp.join("neutrino-2");
            if sib.join("tokenizer.json").is_file() {
                return Some(sib.to_string_lossy().to_string());
            }
        }
    }
    if !models_dir.is_empty() {
        let sib = Path::new(models_dir).join("neutrino-2");
        if sib.join("tokenizer.json").is_file() {
            return Some(sib.to_string_lossy().to_string());
        }
    }
    None
}

/// Ensure the local `neutrino-vk` HTTP server is reachable on `endpoint_url`.
/// If unreachable, spawns `neutrino-vk` with llama.cpp-style flags and polls `/health`.
/// Returns the server's reported `ctx_size` when available.
pub async fn ensure_neutrino_server_running(
    endpoint_url: &str,
    opts: Option<&NeutrinoLaunchOpts>,
) -> Result<Option<u32>, String> {
    let base = endpoint_url.trim().trim_end_matches('/').trim_end_matches("/v1");
    let health_url = format!("{}/health", base);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(800))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let parse_ctx = |body: &str| -> Option<u32> {
        serde_json::from_str::<serde_json::Value>(body)
            .ok()
            .and_then(|v| v.get("ctx_size").and_then(|c| c.as_u64()))
            .map(|c| c as u32)
    };

    if let Ok(res) = client.get(&health_url).send().await {
        if res.status().is_success() {
            let body = res.text().await.unwrap_or_default();
            return Ok(parse_ctx(&body));
        }
    }

    let log_path = std::env::temp_dir().join("neutrino_vk_server.log");
    let log_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("Failed to open {}: {}", log_path.display(), e))?;
    let err_file = log_file
        .try_clone()
        .map_err(|e| format!("Failed to clone log fd: {}", e))?;

    let mut cmd = if let (Some(bin), Some(lo)) = (find_neutrino_binary(), opts) {
        let (host, port) = parse_host_port(endpoint_url);
        let mut c = std::process::Command::new(&bin);
        c.arg("-m").arg(&lo.model_path)
            .arg("--serve")
            .arg("--host").arg(&host)
            .arg("--port").arg(port.to_string());
        let resolved_md = resolve_fv51_model_dir(&lo.model_path, &lo.models_dir);
        if let Some(ref md) = resolved_md {
            c.arg("--model-dir").arg(md);
        }
        if std::env::var("NEUTRINO_NO_DRAFT").ok().as_deref() != Some("1") {
            if let Some(draft_path) = find_fv51_draft_model(&lo.model_path, resolved_md.as_deref()) {
                c.arg("--spec-type").arg("draft")
                    .arg("-md").arg(draft_path)
                    .arg("--draft-max").arg("3")
                    .arg("--draft-p-min").arg("0.85");
            }
        }
        if let Some(alias) = &lo.alias {
            c.arg("--alias").arg(alias);
        }
        let ctx = lo.ctx_size.filter(|&v| v >= 1024).unwrap_or(131072);
        c.arg("-c").arg(ctx.to_string());
        if let Some(b) = lo.n_batch.filter(|&v| v >= 16) {
            c.arg("-b").arg(b.min(4096).to_string());
        }
        if let Some(ub) = lo.n_ubatch.filter(|&v| v >= 16) {
            c.arg("-ub").arg(ub.min(1024).to_string());
        }
        if let Some(k) = &lo.cache_type_k {
            if !k.trim().is_empty() {
                c.arg("-ctk").arg(k.trim());
            }
        }
        if let Some(v) = &lo.cache_type_v {
            if !v.trim().is_empty() {
                c.arg("-ctv").arg(v.trim());
            }
        }
        if let Some(fa) = lo.flash_attn {
            c.arg("-fa").arg(if fa { "on" } else { "off" });
        }
        let eff = lo
            .reasoning_effort
            .as_deref()
            .filter(|s| !s.is_empty() && *s != "auto")
            .unwrap_or("medium");
        c.arg("--reasoning-effort").arg(eff);
        if let Some(rm) = lo.reasoning_mode.as_deref() {
            if rm == "off" || rm == "none" {
                c.arg("--no-thinking");
            } else if rm == "on" {
                c.arg("--thinking");
            }
        }
        tracing::info!("Auto-starting neutrino-vk binary {} with {:?}", bin.display(), c.get_args());
        c
    } else {
        let home = std::env::var("HOME").unwrap_or_default();
        let launcher = Path::new(&home).join(".local/bin/neutrino-vk-server");
        if !launcher.is_file() {
            return Err(format!(
                "neutrino-vk server is not running at {} and neither neutrino-vk nor {} was found",
                endpoint_url,
                launcher.display()
            ));
        }
        tracing::info!("Auto-starting neutrino-vk-server from {}", launcher.display());
        std::process::Command::new(&launcher)
    };

    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::from(log_file))
        .stderr(std::process::Stdio::from(err_file))
        .spawn()
        .map_err(|e| format!("Failed to spawn neutrino-vk: {}", e))?;

    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if let Ok(res) = client.get(&health_url).send().await {
            if res.status().is_success() {
                let body = res.text().await.unwrap_or_default();
                tracing::info!("neutrino-vk server is ready at {}", endpoint_url);
                return Ok(parse_ctx(&body));
            }
        }
    }

    Err(format!(
        "Timed out waiting for neutrino-vk server at {}. Check {}",
        health_url,
        log_path.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_fv51_weights_and_model_refs() {
        assert!(is_fv51_model_ref("neutrino-2/neutrino-2-mac.weights"));
        assert!(is_fv51_model_ref("neutrino-2"));
        assert!(!is_fv51_model_ref("Qwen4-35B.gguf"));

        let dir = std::env::temp_dir().join(format!("exovon_fv51_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let w = dir.join("neutrino-2-mac.weights");
        std::fs::write(&w, b"FV51MAC1\x00\x00\x00\x00\x00\x00\x00\x00").unwrap();
        std::fs::write(
            dir.join("config.json"),
            r#"{"model_type":"neutrino2","max_position_embeddings":131072}"#,
        )
        .unwrap();

        assert!(is_fv51_file(&w));
        let meta = inspect_fv51_metadata(&w);
        assert_eq!(meta.architecture, "neutrino2");
        assert_eq!(meta.max_context_length, Some(131072));
        assert_eq!(meta.model_family, ModelFamily::TextLlm);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
