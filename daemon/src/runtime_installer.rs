// =============================================================================
// Universal Runtime Installer, Selector & Remover
// =============================================================================

use std::fs;
use std::path::Path;
use std::sync::{Arc, OnceLock};

use tokio::sync::Mutex;

use crate::hardware;
use crate::llama_updater_fs::{extract_and_find_bin_dir, swap_runtime_files};
use crate::llama_updater_match::{select_best_release_for_repo, select_patterns_for_backend};
use crate::runtime_catalog::resolve_runtime_entry_sync;
use crate::runtime_installer_extra::{
    install_external_endpoint, install_local_binary, install_python_runtime,
};
use crate::runtime_net::{download_file_resilient, fetch_github_releases_resilient};
use crate::runtime_paths::{
    github_repo_for_runtime, normalize_runtime_id, recommended_llama_backend,
    writable_runtime_backend_dir,
};
use crate::runtime_types::{
    CustomReleaseRecord, InstallRuntimeRequest, RuntimeActionResponse, RuntimeInstallState,
    RuntimeRegistry,
};
use crate::AppState;

static INSTALL_MUTEX: OnceLock<Mutex<()>> = OnceLock::new();

pub(crate) async fn set_install_state(
    state: &Arc<AppState>,
    runtime_id: &str,
    status: &str,
    percent: u8,
    message: &str,
    error: Option<String>,
) {
    let mut guard = state.runtime_install_states.write().await;
    guard.retain(|id, st| id == runtime_id || st.status != "error");
    guard.insert(
        runtime_id.to_string(),
        RuntimeInstallState {
            status: status.to_string(),
            percent,
            message: message.to_string(),
            error,
        },
    );
}

fn slugify_custom_id(raw: &str, fallback_prefix: &str) -> String {
    let cleaned: String = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let collapsed = cleaned
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if collapsed.is_empty() || collapsed == "custom" {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format!("{}-{}", fallback_prefix, ts)
    } else {
        collapsed
    }
}

async fn download_archive_with_progress(
    state: &Arc<AppState>,
    runtime_id: &str,
    url: &str,
    dest: &Path,
) -> Result<(), String> {
    let last_pct = std::sync::Arc::new(std::sync::atomic::AtomicU8::new(10));
    download_file_resilient(url, dest, |downloaded, total| {
        let state = Arc::clone(state);
        let runtime_id = runtime_id.to_string();
        let last_pct = Arc::clone(&last_pct);
        async move {
            let pct = if total > 0 {
                (10 + ((downloaded * 65) / total)).min(75) as u8
            } else {
                let mb = downloaded / (1024 * 1024);
                (15 + (mb.min(55) as u8)).min(70)
            };
            let prev = last_pct.load(std::sync::atomic::Ordering::Relaxed);
            if pct >= prev + 5 {
                last_pct.store(pct, std::sync::atomic::Ordering::Relaxed);
                let msg = if total > 0 {
                    format!("Downloading archive ({}%)...", pct)
                } else {
                    format!("Downloading archive ({:.1} MB)...", downloaded as f64 / (1024.0 * 1024.0))
                };
                set_install_state(&state, &runtime_id, "downloading", pct, &msg, None).await;
            }
        }
    })
    .await
}

pub(crate) async fn unload_if_active_runtime(state: &Arc<AppState>, runtime_id: &str) {
    let active_rt = state.active_runtime_id.read().await.clone();
    if active_rt.as_deref() == Some(runtime_id) {
        let taken = {
            let mut guard = state.engine.write().await;
            guard.take()
        };
        *state.active_model.write().await = None;
        *state.active_runtime_id.write().await = None;
        *state.active_runtime_caps.write().await = None;
        if let Some(eng) = taken {
            match eng {
                crate::ActiveEngine::Llama(mut l) => l.unload(),
                crate::ActiveEngine::LlamaServer(mut ls) => ls.unload().await,
                crate::ActiveEngine::Sglang(mut sg) => sg.unload().await,
                crate::ActiveEngine::RuntimeProcess(mut rp) => rp.unload().await,
                crate::ActiveEngine::ExternalProxy(_) => {}
            }
        }
    }
}

pub async fn install_runtime(
    state: &Arc<AppState>,
    req: InstallRuntimeRequest,
) -> Result<RuntimeActionResponse, String> {
    let lock = INSTALL_MUTEX.get_or_init(|| Mutex::new(()));
    let _guard = lock.lock().await;

    let raw_id = normalize_runtime_id(&req.runtime_id);
    let eff_id = if raw_id == "custom" || raw_id.is_empty() {
        let name_hint = req.custom_name.as_deref().unwrap_or("custom");
        if req.endpoint_url.is_some() {
            slugify_custom_id(name_hint, "custom-endpoint")
        } else if req.local_path.is_some() {
            slugify_custom_id(name_hint, "custom-binary")
        } else {
            slugify_custom_id(name_hint, "custom-runtime")
        }
    } else {
        raw_id
    };

    if let Some(ref endpoint_url) = req.endpoint_url {
        return install_external_endpoint(state, &eff_id, endpoint_url, req.custom_name.as_deref())
            .await;
    }
    if eff_id == "ollama" || eff_id == "lmstudio" {
        let default_ep = if eff_id == "ollama" {
            "http://127.0.0.1:11434"
        } else {
            "http://127.0.0.1:1234"
        };
        return install_external_endpoint(state, &eff_id, default_ep, req.custom_name.as_deref())
            .await;
    }
    if let Some(ref local_path) = req.local_path {
        return install_local_binary(state, &eff_id, local_path, req.custom_name.as_deref()).await;
    }
    if eff_id == "vllm" || eff_id == "sglang" {
        return install_python_runtime(state, &eff_id).await;
    }

    install_github_or_archive_runtime(state, &eff_id, &req).await
}

async fn install_github_or_archive_runtime(
    state: &Arc<AppState>,
    runtime_id: &str,
    req: &InstallRuntimeRequest,
) -> Result<RuntimeActionResponse, String> {
    let hw = hardware::detect();
    let backend = req
        .backend
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| {
            recommended_llama_backend(std::env::consts::OS, std::env::consts::ARCH, &hw).to_string()
        });

    set_install_state(
        state,
        runtime_id,
        "resolving",
        5,
        &format!("Resolving {} ({}) release...", runtime_id, backend),
        None,
    )
    .await;

    let (download_url, asset_name, tag_label) = if let Some(ref custom_url) = req.download_url {
        let trimmed = custom_url.trim();
        if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
            return Err("Custom download_url must start with https:// or http://".to_string());
        }
        let fname = trimmed
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("runtime-archive.tar.gz")
            .to_string();
        let tag = req.release_tag.clone().unwrap_or_else(|| "custom".to_string());
        (trimmed.to_string(), fname, tag)
    } else {
        let repo = github_repo_for_runtime(runtime_id).ok_or_else(|| {
            format!(
                "Unknown runtime '{}' without download_url, endpoint_url, or local_path",
                runtime_id
            )
        })?;
        let patterns =
            select_patterns_for_backend(std::env::consts::OS, std::env::consts::ARCH, &backend);
        if patterns.is_empty() {
            return Err(format!(
                "No release asset pattern for {}/{} backend '{}'",
                std::env::consts::OS,
                std::env::consts::ARCH,
                backend
            ));
        }
        let releases = fetch_github_releases_resilient(repo, 8)
            .await
            .map_err(|(_, msg)| msg)?;
        let (rel, _, asset) = select_best_release_for_repo(
            &releases,
            &patterns,
            req.release_tag.as_deref(),
            runtime_id != "llama-cpp",
        )
        .ok_or_else(|| {
            if runtime_id == "ik-llama" {
                format!(
                    "{} does not publish prebuilt binary releases for '{}'. Build ik_llama.cpp locally and register it via Local Binary, or provide a custom archive URL.",
                    repo, backend
                )
            } else {
                format!(
                    "No matching release archive found in {} for backend '{}'",
                    repo, backend
                )
            }
        })?;
        (
            asset.browser_download_url.clone(),
            asset.name.clone(),
            rel.tag_name.clone(),
        )
    };

    let target_dir = writable_runtime_backend_dir(runtime_id, &backend);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let staging_dir = target_dir.join(format!(".staging-{}", ts));
    let backup_dir = target_dir.join(format!(".backup-{}", ts));
    fs::create_dir_all(&staging_dir)
        .map_err(|e| format!("Failed to create staging dir: {}", e))?;

    let archive_path = staging_dir.join(&asset_name);
    if let Err(e) = download_archive_with_progress(state, runtime_id, &download_url, &archive_path).await {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(e);
    }

    set_install_state(state, runtime_id, "extracting", 80, "Extracting runtime archive...", None)
        .await;
    let bin_src_dir = tokio::task::spawn_blocking({
        let arc = archive_path.clone();
        let stg = staging_dir.clone();
        move || extract_and_find_bin_dir(&arc, &stg)
    })
    .await
    .unwrap_or_else(|e| Err(format!("Extract join error: {}", e)));

    let bin_src_dir = match bin_src_dir {
        Ok(d) => d,
        Err(e) => {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(e);
        }
    };

    unload_if_active_runtime(state, runtime_id).await;
    set_install_state(
        state,
        runtime_id,
        "verifying",
        90,
        "Swapping files and verifying binary...",
        None,
    )
    .await;

    let swap_res = tokio::task::spawn_blocking({
        let dst = target_dir.clone();
        let bak = backup_dir.clone();
        move || swap_runtime_files(&bin_src_dir, &dst, &bak)
    })
    .await
    .unwrap_or_else(|e| Err(format!("Swap join error: {}", e)));

    let _ = fs::remove_dir_all(&staging_dir);
    let _ = fs::remove_dir_all(&backup_dir);

    let (raw_ver, build_num) = swap_res?;
    let ver_str = build_num
        .map(|b| format!("b{}", b))
        .unwrap_or_else(|| {
            if tag_label != "custom" {
                tag_label.clone()
            } else {
                raw_ver.clone().unwrap_or_else(|| "installed".to_string())
            }
        });

    let mut reg = RuntimeRegistry::load();
    reg.selected_backends
        .insert(runtime_id.to_string(), backend.clone());
    reg.versions.insert(
        RuntimeRegistry::version_key(runtime_id, Some(&backend)),
        ver_str.clone(),
    );
    if github_repo_for_runtime(runtime_id).is_none() {
        let display_name = req
            .custom_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("Custom ({})", runtime_id));
        reg.custom_releases.insert(
            runtime_id.to_string(),
            CustomReleaseRecord {
                id: runtime_id.to_string(),
                name: display_name,
                repo_or_url: download_url.clone(),
                backend: backend.clone(),
            },
        );
    }
    reg.save()?;

    let bin_path = target_dir
        .join(crate::llama_server::LlamaServerEngine::binary_name())
        .to_string_lossy()
        .to_string();
    let msg = format!(
        "Installed {} ({}) [{}] in {}",
        runtime_id,
        ver_str,
        backend,
        target_dir.display()
    );
    set_install_state(state, runtime_id, "installed", 100, &msg, None).await;
    let entry = resolve_runtime_entry_sync(runtime_id, &reg);

    Ok(RuntimeActionResponse {
        success: true,
        runtime_id: runtime_id.to_string(),
        backend: Some(backend),
        version: Some(ver_str),
        binary_path: Some(bin_path),
        endpoint_url: None,
        message: msg,
        error: None,
        runtime: entry,
    })
}

pub use crate::runtime_remove::{remove_runtime, select_runtime};
