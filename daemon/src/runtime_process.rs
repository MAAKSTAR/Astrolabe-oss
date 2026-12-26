// =============================================================================
// Universal Runtime Process Manager & Request Sanitizer
// =============================================================================
// Launches vLLM / SGLang (preferring ~/.exovon/venvs/<id>), proxies external
// OpenAI-compatible endpoints (Ollama, LM Studio, custom URLs), and sanitizes
// OpenAI chat completion payloads for strict runtimes.
// =============================================================================

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::process::{Child, Command};
use tokio::sync::RwLock;
use tokio::time::sleep;

use crate::runtime_paths::{find_venv_python, venvs_root_dir};
use crate::runtime_types::RuntimeCapabilities;

pub struct ManagedPythonServer {
    pub runtime_id: String,
    pub model_path: String,
    pub model_name: String,
    pub port: u16,
    pub ctx_size: u32,
    child: Child,
}

pub struct ExternalEndpointEngine {
    pub runtime_id: String,
    pub endpoint_url: String,
    pub model_name: String,
    pub ctx_size: Option<u32>,
}

impl ExternalEndpointEngine {
    pub fn completions_url(&self) -> String {
        normalize_completions_url(&self.endpoint_url)
    }
}

pub fn normalize_completions_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.ends_with("/v1/chat/completions") {
        trimmed.to_string()
    } else if trimmed.ends_with("/v1") {
        format!("{}/chat/completions", trimmed)
    } else {
        format!("{}/v1/chat/completions", trimmed)
    }
}

/// Sanitize /v1/chat/completions request JSON before forwarding to runtimes.
/// Strips llama.cpp-only fields when `supports_repeat_penalty == false` and
/// optionally overrides `"model"` when routing to an external endpoint.
pub fn sanitize_chat_completion_payload(
    raw_bytes: &[u8],
    caps: &RuntimeCapabilities,
    override_model: Option<&str>,
) -> Vec<u8> {
    let Ok(mut val) = serde_json::from_slice::<serde_json::Value>(raw_bytes) else {
        return raw_bytes.to_vec();
    };
    let Some(obj) = val.as_object_mut() else {
        return raw_bytes.to_vec();
    };

    if !caps.supports_repeat_penalty {
        for key in [
            "repeat_penalty",
            "repeat_last_n",
            "top_k",
            "min_p",
            "tfs_z",
            "typical_p",
            "mirostat",
            "mirostat_tau",
            "mirostat_eta",
            "penalize_nl",
        ] {
            obj.remove(key);
        }
    }

    if let Some(target_model) = override_model {
        let should_replace = obj
            .get("model")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().is_empty() || s.trim() == "default")
            .unwrap_or(true);
        if should_replace && !target_model.trim().is_empty() {
            obj.insert(
                "model".to_string(),
                serde_json::Value::String(target_model.to_string()),
            );
        }
    }

    serde_json::to_vec(&val).unwrap_or_else(|_| raw_bytes.to_vec())
}

fn infer_tool_call_parser(model_path: &str) -> &'static str {
    let l = model_path.to_ascii_lowercase();
    if l.contains("qwen3") {
        "qwen3_coder"
    } else if l.contains("qwen") {
        "hermes"
    } else if l.contains("llama-3") || l.contains("llama3") {
        "llama3_json"
    } else if l.contains("mistral") {
        "mistral"
    } else {
        "hermes"
    }
}

pub fn build_python_runtime_args(
    runtime_id: &str,
    model_path: &str,
    port: u16,
    ctx_size: u32,
    tensor_parallel_size: Option<u32>,
    gpu_memory_utilization: Option<f32>,
) -> Vec<String> {
    let mut args = Vec::new();
    if runtime_id == "vllm" {
        args.extend([
            "serve".to_string(),
            model_path.to_string(),
            "--host".to_string(),
            "127.0.0.1".to_string(),
            "--port".to_string(),
            port.to_string(),
            "--enable-auto-tool-choice".to_string(),
            "--tool-call-parser".to_string(),
            infer_tool_call_parser(model_path).to_string(),
        ]);
        if ctx_size > 0 {
            args.push("--max-model-len".to_string());
            args.push(ctx_size.to_string());
        }
        if let Some(tp) = tensor_parallel_size.filter(|&n| n > 0) {
            args.push("--tp".to_string());
            args.push(tp.to_string());
        }
        if let Some(util) = gpu_memory_utilization.filter(|&u| u > 0.05 && u <= 1.0) {
            args.push("--gpu-memory-utilization".to_string());
            args.push(format!("{:.2}", util));
        }
    } else {
        args.extend([
            "-m".to_string(),
            "sglang.launch_server".to_string(),
            "--model-path".to_string(),
            model_path.to_string(),
            "--host".to_string(),
            "127.0.0.1".to_string(),
            "--port".to_string(),
            port.to_string(),
        ]);
        if ctx_size > 0 {
            args.push("--context-length".to_string());
            args.push(ctx_size.to_string());
        }
        if let Some(tp) = tensor_parallel_size.filter(|&n| n > 0) {
            args.push("--tp".to_string());
            args.push(tp.to_string());
        }
        if let Some(util) = gpu_memory_utilization.filter(|&u| u > 0.05 && u <= 1.0) {
            args.push("--mem-fraction-static".to_string());
            args.push(format!("{:.2}", util));
        }
    }
    args
}

fn resolve_python_executable(runtime_id: &str) -> (PathBuf, bool) {
    let venv_dir = venvs_root_dir().join(runtime_id);
    if runtime_id == "vllm" {
        let cli = if cfg!(windows) {
            venv_dir.join("Scripts").join("vllm.exe")
        } else {
            venv_dir.join("bin").join("vllm")
        };
        if cli.is_file() {
            return (cli, true);
        }
        if let Some(py) = find_venv_python(&venv_dir) {
            return (py, false);
        }
        return (PathBuf::from("vllm"), true);
    }

    if let Some(py) = find_venv_python(&venv_dir) {
        return (py, false);
    }
    (PathBuf::from("python3"), false)
}

impl ManagedPythonServer {
    pub async fn load(
        runtime_id: &str,
        model_path: &str,
        port: u16,
        ctx_size: u32,
        tensor_parallel_size: Option<u32>,
        gpu_memory_utilization: Option<f32>,
        loading_tracker: Option<(Arc<RwLock<Option<crate::LoadingProgressDto>>>, String)>,
    ) -> Result<Self, String> {
        let path = Path::new(model_path);
        if !path.exists() {
            return Err(format!("Model path not found: {}", model_path));
        }
        let model_name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "unknown".to_string());

        let (exe, is_vllm_cli) = resolve_python_executable(runtime_id);
        let mut args = build_python_runtime_args(
            runtime_id,
            model_path,
            port,
            ctx_size,
            tensor_parallel_size,
            gpu_memory_utilization,
        );
        if runtime_id == "vllm" && !is_vllm_cli {
            // Fallback to `python3 -m vllm.entrypoints.openai.api_server` without `serve`
            if args.first().map(|s| s == "serve").unwrap_or(false) {
                args.remove(0);
            }
            args.insert(0, "vllm.entrypoints.openai.api_server".to_string());
            args.insert(0, "-m".to_string());
            if let Some(pos) = args.iter().position(|a| a == model_path) {
                args.insert(pos, "--model".to_string());
            }
        }

        tracing::info!("Spawning {} ({}) on port {}: {:?}", runtime_id, exe.display(), port, args);

        let log_path = std::env::temp_dir().join(format!("exovon_{}.log", runtime_id));
        let log_file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&log_path)
            .map_err(|e| format!("Failed to open log file: {}", e))?;
        let err_file = log_file
            .try_clone()
            .map_err(|e| format!("Failed to clone log file: {}", e))?;

        let mut cmd = Command::new(&exe);
        cmd.args(&args)
            .stdout(log_file)
            .stderr(err_file)
            .kill_on_drop(true);

        if let Some((ref lock, ref model_id)) = loading_tracker {
            let mut guard = lock.write().await;
            *guard = Some(crate::LoadingProgressDto {
                model_id: model_id.clone(),
                percent: 15,
                stage: format!("Starting {} server...", runtime_id),
            });
        }

        let child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn {} ({}): {}", runtime_id, exe.display(), e))?;

        let mut server = Self {
            runtime_id: runtime_id.to_string(),
            model_path: model_path.to_string(),
            model_name,
            port,
            ctx_size,
            child,
        };

        if let Err(e) = server.wait_until_ready(&log_path, loading_tracker).await {
            server.unload().await;
            return Err(e);
        }

        Ok(server)
    }

    async fn wait_until_ready(
        &mut self,
        log_path: &Path,
        loading_tracker: Option<(Arc<RwLock<Option<crate::LoadingProgressDto>>>, String)>,
    ) -> Result<(), String> {
        let client = reqwest::Client::new();
        let health_url = format!("http://127.0.0.1:{}/health", self.port);
        let max_attempts = 240; // 120s (500ms * 240) for large HF weights

        for attempt in 1..=max_attempts {
            if let Ok(Some(status)) = self.child.try_wait() {
                let tail = std::fs::read_to_string(log_path)
                    .ok()
                    .map(|c| {
                        c.lines()
                            .filter(|l| !l.trim().is_empty())
                            .rev()
                            .take(6)
                            .collect::<Vec<_>>()
                            .into_iter()
                            .rev()
                            .collect::<Vec<_>>()
                            .join(" | ")
                    })
                    .unwrap_or_default();
                return Err(format!(
                    "{} exited prematurely (status {}): {}",
                    self.runtime_id, status, tail
                ));
            }
            if let Ok(resp) = client.get(&health_url).send().await {
                if resp.status().is_success() {
                    if let Some((ref lock, ref model_id)) = loading_tracker {
                        let mut guard = lock.write().await;
                        *guard = Some(crate::LoadingProgressDto {
                            model_id: model_id.clone(),
                            percent: 100,
                            stage: "Ready".to_string(),
                        });
                    }
                    return Ok(());
                }
            }
            if attempt % 4 == 0 {
                if let Some((ref lock, ref model_id)) = loading_tracker {
                    let pct = (20 + (attempt * 70 / max_attempts)).min(92) as u8;
                    let mut guard = lock.write().await;
                    *guard = Some(crate::LoadingProgressDto {
                        model_id: model_id.clone(),
                        percent: pct,
                        stage: format!("Loading weights into {}...", self.runtime_id),
                    });
                }
            }
            sleep(Duration::from_millis(500)).await;
        }
        Err(format!("Timeout waiting for {} to become healthy", self.runtime_id))
    }

    pub async fn unload(&mut self) {
        tracing::info!("Killing {} process for: {}", self.runtime_id, self.model_name);
        let _ = self.child.kill().await;
        let _ = self.child.wait().await;
    }
}

impl Drop for ManagedPythonServer {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_payload_when_repeat_penalty_unsupported() {
        let input = serde_json::json!({
            "model": "default",
            "messages": [{"role": "user", "content": "hi"}],
            "repeat_penalty": 1.15,
            "top_k": 40,
            "min_p": 0.05,
            "temperature": 0.6
        });
        let raw = serde_json::to_vec(&input).unwrap();

        let strict_caps = RuntimeCapabilities::vllm_or_sglang();
        let cleaned = sanitize_chat_completion_payload(&raw, &strict_caps, Some("Qwen/Qwen3-8B"));
        let out: serde_json::Value = serde_json::from_slice(&cleaned).unwrap();
        assert!(out.get("repeat_penalty").is_none());
        assert!(out.get("top_k").is_none());
        assert!(out.get("min_p").is_none());
        assert_eq!(out["temperature"], 0.6);
        assert_eq!(out["model"], "Qwen/Qwen3-8B");

        let llama_caps = RuntimeCapabilities::llama_cpp();
        let kept = sanitize_chat_completion_payload(&raw, &llama_caps, None);
        let kept_val: serde_json::Value = serde_json::from_slice(&kept).unwrap();
        assert_eq!(kept_val["repeat_penalty"], 1.15);
        assert_eq!(kept_val["top_k"], 40);
    }

    #[test]
    fn builds_vllm_and_sglang_args_and_normalizes_urls() {
        let vllm_args = build_python_runtime_args("vllm", "/models/Qwen3-8B", 47992, 32768, Some(2), Some(0.85));
        assert!(vllm_args.contains(&"serve".to_string()));
        assert!(vllm_args.contains(&"--max-model-len".to_string()));
        assert!(vllm_args.contains(&"--tp".to_string()));
        assert!(vllm_args.contains(&"--gpu-memory-utilization".to_string()));
        assert!(vllm_args.contains(&"--enable-auto-tool-choice".to_string()));

        assert_eq!(normalize_completions_url("http://127.0.0.1:11434"), "http://127.0.0.1:11434/v1/chat/completions");
        assert_eq!(normalize_completions_url("http://127.0.0.1:1234/v1/"), "http://127.0.0.1:1234/v1/chat/completions");
    }
}
