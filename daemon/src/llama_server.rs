// =============================================================================
// llama-server Backend Module
// =============================================================================
// Spawns and manages the `llama-server` child process (from upstream llama.cpp).
// Used for running all GGUF models with full architecture support (Spark 2.5/2.6,
// Qwen, Llama, Gemma, DeepSeek, etc.) and native Vulkan GPU offloading.
// =============================================================================

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::process::{Child, Command};
use tokio::sync::RwLock;
use tokio::time::sleep;

pub type LoadingTracker = (Arc<RwLock<Option<crate::LoadingProgressDto>>>, String);

pub struct LlamaServerEngine {
    pub model_path: String,
    pub model_name: String,
    pub port: u16,
    pub ctx_size: u32,
    child: Child,
}

impl LlamaServerEngine {
    pub fn binary_name() -> &'static str {
        if cfg!(windows) {
            "llama-server.exe"
        } else {
            "llama-server"
        }
    }

    pub fn binary_path() -> Option<PathBuf> {
        Self::find_binary()
    }

    /// Find the llama-server binary in candidate locations.
    fn find_binary() -> Option<PathBuf> {
        let bin = Self::binary_name();
        let mut candidates = Vec::new();

        // 1. Current executable directory (and bin/ subfolder)
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                candidates.push(parent.join(bin));
                candidates.push(parent.join("bin").join(bin));
            }
        }

        // 2. Relative to workspace / daemon directory
        candidates.push(PathBuf::from("daemon/bin").join(bin));
        candidates.push(PathBuf::from("bin").join(bin));

        // 3. User local share & application data paths
        if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            let home_path = PathBuf::from(&home);
            candidates.push(home_path.join(".local/share/astrolabe/daemon").join(bin));
            candidates.push(home_path.join(".local/share/astrolabe/resources/app/daemon").join(bin));
            candidates.push(home_path.join(".local/share/astrolabe").join(bin));
            candidates.push(home_path.join(".local/share/astrolabe/bin").join(bin));
            candidates.push(home_path.join("AppData/Local/astrolabe/daemon").join(bin));
        }

        // 4. System PATH
        if let Ok(path_var) = std::env::var("PATH") {
            let sep = if cfg!(windows) { ';' } else { ':' };
            for dir in path_var.split(sep) {
                candidates.push(Path::new(dir).join(bin));
            }
        }

        candidates.into_iter().find(|p| p.is_file())
    }

    /// Check if llama-server binary is present on the system.
    pub fn is_available() -> bool {
        Self::find_binary().is_some()
    }

    /// Spawn the llama-server as a managed child process (using default binary discovery).
    pub async fn load(
        model_path: &str,
        port: u16,
        ctx_size: u32,
        n_gpu_layers: i32,
        n_threads: u32,
        n_batch: u32,
        n_ubatch: u32,
        flash_attn: bool,
        use_mmap: bool,
        no_kv_offload: bool,
        cache_type_k: Option<String>,
        cache_type_v: Option<String>,
        loading_tracker: Option<LoadingTracker>,
    ) -> Result<Self, String> {
        Self::load_with_binary(
            None,
            model_path,
            port,
            ctx_size,
            n_gpu_layers,
            n_threads,
            n_batch,
            n_ubatch,
            flash_attn,
            use_mmap,
            no_kv_offload,
            cache_type_k,
            cache_type_v,
            loading_tracker,
        )
        .await
    }

    /// Spawn a specific llama-server binary (or auto-discovered fallback) with isolated library path.
    pub async fn load_with_binary(
        binary_override: Option<PathBuf>,
        model_path: &str,
        port: u16,
        ctx_size: u32,
        n_gpu_layers: i32,
        n_threads: u32,
        n_batch: u32,
        n_ubatch: u32,
        flash_attn: bool,
        use_mmap: bool,
        no_kv_offload: bool,
        cache_type_k: Option<String>,
        cache_type_v: Option<String>,
        loading_tracker: Option<LoadingTracker>,
    ) -> Result<Self, String> {
        let opts = crate::llama_args::LlamaLoadOptions {
            model_path: model_path.to_string(),
            port,
            ctx_size,
            n_gpu_layers,
            n_threads,
            n_batch,
            n_ubatch,
            flash_attn,
            use_mmap,
            no_kv_offload,
            cache_type_k,
            cache_type_v,
            ..Default::default()
        };
        Self::load_with_options(binary_override, opts, loading_tracker).await
    }

    /// Spawn a specific llama-server binary using full `LlamaLoadOptions` (PLE, lazy-mode, speculative, etc.).
    pub async fn load_with_options(
        binary_override: Option<PathBuf>,
        opts: crate::llama_args::LlamaLoadOptions,
        loading_tracker: Option<LoadingTracker>,
    ) -> Result<Self, String> {
        let path = Path::new(&opts.model_path);
        if !path.exists() {
            return Err(format!("Model file not found: {}", opts.model_path));
        }

        let binary_path = match binary_override {
            Some(p) if p.is_file() => p,
            Some(p) => return Err(format!("Selected llama-server binary not found: {}", p.display())),
            None => Self::find_binary().ok_or_else(|| {
                "llama-server binary not found in candidate paths".to_string()
            })?,
        };

        let model_name = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "unknown".to_string());

        let bin_dir = binary_path.parent().unwrap_or_else(|| Path::new("."));
        let lib_var = if cfg!(target_os = "macos") {
            "DYLD_LIBRARY_PATH"
        } else {
            "LD_LIBRARY_PATH"
        };
        let lib_path = match std::env::var(lib_var) {
            Ok(prev) if !prev.is_empty() => format!("{}:{}", bin_dir.display(), prev),
            _ => bin_dir.display().to_string(),
        };

        let port = opts.port;
        let ctx_size = opts.ctx_size;
        let cli_args = crate::llama_args::build_llama_server_args(&opts);

        tracing::info!("🚀 Spawning llama-server for model: {} on port {}", model_name, port);
        tracing::info!("   Binary: {}", binary_path.display());
        tracing::info!("   Exact Args: {:?}", cli_args);

        let mut cmd = Command::new(&binary_path);
        cmd.args(&cli_args).env(lib_var, &lib_path);
        apply_vulkan_apu_env(&mut cmd, &binary_path);

        let log_path = std::env::temp_dir().join("llama_server.log");
        let log_file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&log_path)
            .map_err(|e| format!("Failed to open log file: {}", e))?;
        let err_file = log_file.try_clone()
            .map_err(|e| format!("Failed to clone log file handle: {}", e))?;

        cmd.stdout(log_file);
        cmd.stderr(err_file);
        cmd.kill_on_drop(true);

        if let Some((ref lock, ref model_id)) = loading_tracker {
            let mut guard = lock.write().await;
            *guard = Some(crate::LoadingProgressDto {
                model_id: model_id.clone(),
                percent: 5,
                stage: "Starting llama-server...".to_string(),
            });
        }

        let child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn llama-server: {}", e))?;

        let mut engine = Self {
            model_path: opts.model_path,
            model_name: model_name.clone(),
            port,
            ctx_size,
            child,
        };

        if let Err(e) = engine.wait_until_ready(&log_path, loading_tracker).await {
            engine.unload().await;
            return Err(e);
        }

        tracing::info!("✅ llama-server ready: {}", model_name);
        Ok(engine)
    }

    fn parse_offload_counts(line: &str) -> Option<(u32, u32)> {
        let idx = line.find("offloaded ")?;
        let rest = &line[idx + "offloaded ".len()..];
        let token = rest.split_whitespace().next()?;
        let (x_str, y_str) = token.split_once('/')?;
        let x = x_str.parse::<u32>().ok()?;
        let y = y_str.parse::<u32>().ok()?;
        Some((x, y))
    }

    fn parse_log_line(
        line: &str,
        current_percent: &mut u8,
        current_stage: &mut String,
        total_dots: &mut usize,
    ) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return;
        }

        if trimmed.contains("llama_model_loader: loaded meta data") {
            *current_percent = (*current_percent).max(12);
            *current_stage = "Reading GGUF metadata...".to_string();
        } else if trimmed.contains("print_info:") || trimmed.contains("load_hparams:") {
            *current_percent = (*current_percent).max(18);
            *current_stage = "Parsing model architecture...".to_string();
        } else if trimmed.contains("load_vocab:") {
            *current_percent = (*current_percent).max(22);
            *current_stage = "Loading tokenizer vocabulary...".to_string();
        } else if trimmed.contains("load_tensors: loading model tensors") {
            *current_percent = (*current_percent).max(26);
            *current_stage = "Preparing tensor buffers...".to_string();
        } else if trimmed.contains("load_tensors:") && trimmed.contains("offloaded") {
            if let Some((x, y)) = Self::parse_offload_counts(trimmed) {
                if y > 0 {
                    // Offload summary marks the handoff into weight transfer; keep room for progress dots
                    *current_percent = (*current_percent).max(32);
                    *current_stage = if x > 0 {
                        format!("Offloading {}/{} layers to GPU...", x, y)
                    } else {
                        "Loading layers to CPU RAM...".to_string()
                    };
                }
            } else {
                *current_percent = (*current_percent).max(32);
                *current_stage = "Offloading layers...".to_string();
            }
        } else if trimmed.contains("llama_kv_cache") || trimmed.contains("KV buffer size") || trimmed.contains("llama_memory") {
            *current_percent = (*current_percent).max(85);
            *current_stage = "Allocating KV cache...".to_string();
        } else if trimmed.contains("sched_reserve") || trimmed.contains("compute buffer size") || trimmed.contains("graph_reserve") {
            *current_percent = (*current_percent).max(90);
            *current_stage = "Reserving compute graph buffers...".to_string();
        } else if trimmed.contains("warming up")
            || trimmed.contains("starting the main loop")
            || trimmed.contains("server is listening")
        {
            *current_percent = (*current_percent).max(95);
            *current_stage = "Finalizing inference server...".to_string();
        } else if trimmed.chars().all(|c| c == '.') {
            // Line comprised solely of progress dots flushed with newline
            let _ = total_dots;
        }
    }

    fn update_progress_from_log(
        log_path: &Path,
        log_offset: &mut u64,
        pending_line: &mut String,
        current_percent: &mut u8,
        current_stage: &mut String,
        total_dots: &mut usize,
    ) -> bool {
        let mut file = match std::fs::File::open(log_path) {
            Ok(f) => f,
            Err(_) => return false,
        };
        if file.seek(SeekFrom::Start(*log_offset)).is_err() {
            return false;
        }
        let mut buf = Vec::new();
        if file.read_to_end(&mut buf).is_err() || buf.is_empty() {
            return false;
        }
        *log_offset += buf.len() as u64;

        let prev_pct = *current_percent;
        let prev_stage = current_stage.clone();
        let text = String::from_utf8_lossy(&buf);

        for ch in text.chars() {
            if ch == '\n' || ch == '\r' {
                let line = std::mem::take(pending_line);
                Self::parse_log_line(&line, current_percent, current_stage, total_dots);
            } else {
                pending_line.push(ch);
                if ch == '.' && pending_line.chars().all(|c| c == '.' || c.is_whitespace()) {
                    *total_dots += 1;
                    let dot_pct = 32u8.saturating_add(((*total_dots * 50) / 100).min(50) as u8);
                    if dot_pct > *current_percent {
                        *current_percent = dot_pct;
                    }
                    if *current_percent >= 32 && *current_percent <= 82 {
                        *current_stage = format!("Loading model weights... ({}%)", *current_percent);
                    }
                }
            }
        }

        *current_percent != prev_pct || *current_stage != prev_stage
    }

    /// Polls the llama-server health endpoint until ready while streaming real load progress from its log.
    async fn wait_until_ready(
        &mut self,
        log_path: &Path,
        loading_tracker: Option<LoadingTracker>,
    ) -> Result<(), String> {
        let client = reqwest::Client::new();
        let health_url = format!("http://127.0.0.1:{}/health", self.port);
        let max_attempts = 480; // 120 seconds max wait (250ms * 480)
        let mut log_offset: u64 = 0;
        let mut pending_line = String::new();
        let mut current_percent: u8 = 8;
        let mut current_stage = "Initializing inference server...".to_string();
        let mut total_dots: usize = 0;

        for attempt in 1..=max_attempts {
            if Self::update_progress_from_log(
                log_path,
                &mut log_offset,
                &mut pending_line,
                &mut current_percent,
                &mut current_stage,
                &mut total_dots,
            ) {
                if let Some((ref lock, ref model_id)) = loading_tracker {
                    let mut guard = lock.write().await;
                    *guard = Some(crate::LoadingProgressDto {
                        model_id: model_id.clone(),
                        percent: current_percent.min(95),
                        stage: current_stage.clone(),
                    });
                }
            }

            if let Ok(Some(status)) = self.child.try_wait() {
                let reason = if let Ok(content) = std::fs::read_to_string(log_path) {
                    let lines: Vec<&str> = content.lines().filter(|l| !l.trim().is_empty()).collect();
                    if lines.is_empty() {
                        "empty log".to_string()
                    } else {
                        lines.iter().rev().take(5).rev().cloned().collect::<Vec<_>>().join(" \n ")
                    }
                } else {
                    "could not read log".to_string()
                };
                let err_msg = if !reason.is_empty() {
                    format!("llama-server failed: {}", reason)
                } else {
                    format!("llama-server exited prematurely with status {}", status)
                };
                return Err(err_msg);
            }

            match client.get(&health_url).send().await {
                Ok(resp) if resp.status().is_success() => {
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
                _ => {
                    tracing::debug!("Waiting for llama-server (attempt {}/{})", attempt, max_attempts);
                    sleep(Duration::from_millis(250)).await;
                }
            }
        }

        Err("Timeout waiting for llama-server to become healthy".to_string())
    }

    /// Kill the llama-server child process and reap it cleanly.
    pub async fn unload(&mut self) {
        tracing::info!("🗑️  Killing llama-server process for: {}", self.model_name);
        let _ = self.child.kill().await;
        let _ = self.child.wait().await;
    }
}

impl Drop for LlamaServerEngine {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

/// Apply verified Mesa RADV / Vulkan RDNA3 APU tuning env vars unless caller overrides them.
fn apply_vulkan_apu_env(cmd: &mut Command, binary_path: &Path) {
    let is_vulkan = binary_path
        .to_string_lossy()
        .to_ascii_lowercase()
        .contains("vulkan");
    if !is_vulkan {
        return;
    }
    if std::env::var_os("GGML_VK_ALLOW_GRAPHICS_QUEUE").is_none() {
        cmd.env("GGML_VK_ALLOW_GRAPHICS_QUEUE", "1");
    }
    if cfg!(target_os = "linux") && std::env::var_os("AMD_DEBUG").is_none() && has_amd_drm_gpu() {
        cmd.env("AMD_DEBUG", "w64");
    }
}

fn has_amd_drm_gpu() -> bool {
    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else {
        return false;
    };
    entries.flatten().any(|entry| {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with("card") || name.contains('-') {
            return false;
        }
        std::fs::read_to_string(entry.path().join("device/vendor"))
            .map(|v| v.trim().eq_ignore_ascii_case("0x1002"))
            .unwrap_or(false)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_llama_server_stages_and_dots_progressively() {
        let dir = std::env::temp_dir().join(format!("exovon_llama_log_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let log_path = dir.join("llama_server.log");
        let _ = std::fs::remove_file(&log_path);

        let mut offset = 0u64;
        let mut pending = String::new();
        let mut pct = 8u8;
        let mut stage = "Initializing...".to_string();
        let mut dots = 0usize;

        std::fs::write(
            &log_path,
            "llama_model_loader: loaded meta data with 45 key-value pairs\n\
             print_info: file format = GGUF V3 (latest)\n\
             load_tensors: loading model tensors, this can take a while... (mmap = true)\n\
             ....................",
        )
        .unwrap();

        let changed1 = LlamaServerEngine::update_progress_from_log(
            &log_path,
            &mut offset,
            &mut pending,
            &mut pct,
            &mut stage,
            &mut dots,
        );
        assert!(changed1);
        assert_eq!(dots, 20);
        assert!(pct >= 42);

        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(&log_path).unwrap();
        writeln!(
            f,
            "\nload_tensors: offloaded 36/36 layers to GPU\n\
             llama_kv_cache: size = 2048.00 MiB\n\
             sched_reserve: reserving 512.00 MiB"
        )
        .unwrap();

        let changed2 = LlamaServerEngine::update_progress_from_log(
            &log_path,
            &mut offset,
            &mut pending,
            &mut pct,
            &mut stage,
            &mut dots,
        );
        assert!(changed2);
        assert_eq!(pct, 90);

        writeln!(f, "main: server is listening on http://127.0.0.1:47995 - starting the main loop").unwrap();
        let changed3 = LlamaServerEngine::update_progress_from_log(
            &log_path,
            &mut offset,
            &mut pending,
            &mut pct,
            &mut stage,
            &mut dots,
        );
        assert!(changed3);
        assert_eq!(pct, 95);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
