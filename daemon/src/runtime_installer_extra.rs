// =============================================================================
// Python venv (vLLM / SGLang), External Endpoint & Local Binary Installers
// =============================================================================

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use crate::llama_updater_fs::probe_llama_server_version;
use crate::runtime_catalog::resolve_runtime_entry_sync;
use crate::runtime_installer::set_install_state;
use crate::runtime_paths::{find_venv_python, venvs_root_dir};
use crate::runtime_types::{
    ExternalEndpointRecord, LocalBinaryRecord, RuntimeActionResponse, RuntimeRegistry,
};
use crate::AppState;

pub async fn install_external_endpoint(
    state: &Arc<AppState>,
    runtime_id: &str,
    raw_url: &str,
    custom_name: Option<&str>,
) -> Result<RuntimeActionResponse, String> {
    let url = raw_url.trim().trim_end_matches('/').to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("External endpoint URL must start with http:// or https://".to_string());
    }

    set_install_state(state, runtime_id, "installing", 50, "Validating endpoint...", None).await;

    let probe_url = format!("{}/v1/models", url);
    let is_up = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
    {
        Ok(c) => c
            .get(&probe_url)
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false),
        Err(_) => false,
    };

    let display_name = custom_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| match runtime_id {
            "ollama" => "Ollama (External)".to_string(),
            "lmstudio" => "LM Studio (External)".to_string(),
            _ => format!("Custom OpenAI ({})", runtime_id),
        });

    let mut reg = RuntimeRegistry::load();
    reg.external_endpoints.insert(
        runtime_id.to_string(),
        ExternalEndpointRecord {
            id: runtime_id.to_string(),
            name: display_name,
            endpoint_url: url.clone(),
            kind: "external_openai".to_string(),
            supported_formats: if runtime_id == "ollama" {
                vec!["ollama".into(), "gguf".into()]
            } else {
                vec!["openai".into(), "gguf".into()]
            },
        },
    );
    reg.versions.insert(
        runtime_id.to_string(),
        if is_up { "connected".into() } else { "configured".into() },
    );
    reg.save()?;

    let msg = if is_up {
        format!("Connected external runtime '{}' at {}", runtime_id, url)
    } else {
        format!(
            "Registered external runtime '{}' at {} (server not currently reachable)",
            runtime_id, url
        )
    };
    set_install_state(state, runtime_id, "installed", 100, &msg, None).await;
    let entry = resolve_runtime_entry_sync(runtime_id, &reg);
    Ok(RuntimeActionResponse {
        success: true,
        runtime_id: runtime_id.to_string(),
        backend: Some("http".to_string()),
        version: reg.versions.get(runtime_id).cloned(),
        binary_path: None,
        endpoint_url: Some(url),
        message: msg,
        error: None,
        runtime: entry,
    })
}

pub async fn install_local_binary(
    state: &Arc<AppState>,
    runtime_id: &str,
    local_path: &str,
    custom_name: Option<&str>,
) -> Result<RuntimeActionResponse, String> {
    let trimmed = local_path.trim();
    let p = PathBuf::from(trimmed);
    if !p.is_file() {
        return Err(format!("Local binary not found: {}", trimmed));
    }

    set_install_state(state, runtime_id, "installing", 60, "Probing local binary...", None).await;
    let probe_path = p.clone();
    let (raw_ver, build) = tokio::task::spawn_blocking(move || probe_llama_server_version(&probe_path))
        .await
        .unwrap_or((None, None));
    if raw_ver.is_none() && build.is_none() {
        return Err(format!("Binary '{}' failed --version/--help smoke check.", trimmed));
    }

    let ver_str = build
        .map(|b| format!("b{}", b))
        .or(raw_ver)
        .unwrap_or_else(|| "local".to_string());
    let display_name = custom_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("Local Binary ({})", runtime_id));

    let mut reg = RuntimeRegistry::load();
    reg.local_binaries.insert(
        runtime_id.to_string(),
        LocalBinaryRecord {
            id: runtime_id.to_string(),
            name: display_name,
            binary_path: trimmed.to_string(),
            kind: "llama_cpp".to_string(),
            version: Some(ver_str.clone()),
        },
    );
    reg.versions.insert(runtime_id.to_string(), ver_str.clone());
    reg.save()?;

    let msg = format!("Registered local binary '{}' ({})", trimmed, ver_str);
    set_install_state(state, runtime_id, "installed", 100, &msg, None).await;
    let entry = resolve_runtime_entry_sync(runtime_id, &reg);
    Ok(RuntimeActionResponse {
        success: true,
        runtime_id: runtime_id.to_string(),
        backend: Some("local".to_string()),
        version: Some(ver_str),
        binary_path: Some(trimmed.to_string()),
        endpoint_url: None,
        message: msg,
        error: None,
        runtime: entry,
    })
}

pub async fn install_python_runtime(
    state: &Arc<AppState>,
    runtime_id: &str,
) -> Result<RuntimeActionResponse, String> {
    let venv_dir = venvs_root_dir().join(runtime_id);
    let pkg = if runtime_id == "sglang" { "sglang[all]" } else { "vllm" };

    set_install_state(
        state,
        runtime_id,
        "installing",
        15,
        &format!("Creating isolated venv at {}...", venv_dir.display()),
        None,
    )
    .await;

    if let Some(parent) = venv_dir.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create venv parent: {}", e))?;
    }

    let has_uv = tokio::process::Command::new("uv")
        .arg("--version")
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false);

    if has_uv {
        if find_venv_python(&venv_dir).is_none() {
            let out = tokio::process::Command::new("uv")
                .arg("venv")
                .arg(&venv_dir)
                .output()
                .await
                .map_err(|e| format!("Failed to run uv venv: {}", e))?;
            if !out.status.success() {
                return Err(format!("uv venv failed: {}", String::from_utf8_lossy(&out.stderr)));
            }
        }
        let py = find_venv_python(&venv_dir)
            .ok_or_else(|| "Python interpreter not found inside created uv venv".to_string())?;
        set_install_state(
            state,
            runtime_id,
            "installing",
            45,
            &format!("Installing {} via uv pip...", pkg),
            None,
        )
        .await;
        let out = tokio::process::Command::new("uv")
            .arg("pip")
            .arg("install")
            .arg("--python")
            .arg(&py)
            .arg(pkg)
            .output()
            .await
            .map_err(|e| format!("Failed to run uv pip install: {}", e))?;
        if !out.status.success() {
            return Err(format!(
                "uv pip install {} failed: {}",
                pkg,
                String::from_utf8_lossy(&out.stderr)
            ));
        }
    } else {
        if find_venv_python(&venv_dir).is_none() {
            let out = tokio::process::Command::new("python3")
                .arg("-m")
                .arg("venv")
                .arg(&venv_dir)
                .output()
                .await
                .map_err(|e| format!("Failed to run python3 -m venv: {}", e))?;
            if !out.status.success() {
                return Err(format!(
                    "python3 -m venv failed: {}",
                    String::from_utf8_lossy(&out.stderr)
                ));
            }
        }
        let py = find_venv_python(&venv_dir)
            .ok_or_else(|| "Python interpreter not found inside venv".to_string())?;
        set_install_state(
            state,
            runtime_id,
            "installing",
            45,
            &format!("Installing {} into isolated venv...", pkg),
            None,
        )
        .await;
        let out = tokio::process::Command::new(&py)
            .arg("-m")
            .arg("pip")
            .arg("install")
            .arg("--upgrade")
            .arg(pkg)
            .output()
            .await
            .map_err(|e| format!("Failed to run venv pip install: {}", e))?;
        if !out.status.success() {
            return Err(format!(
                "venv pip install {} failed: {}",
                pkg,
                String::from_utf8_lossy(&out.stderr)
            ));
        }
    }

    let py = find_venv_python(&venv_dir)
        .ok_or_else(|| "Python interpreter missing after install".to_string())?;
    let ver_out = tokio::process::Command::new(&py)
        .arg("-c")
        .arg(format!(
            "import importlib.metadata; print(importlib.metadata.version('{}'))",
            runtime_id
        ))
        .output()
        .await
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "installed".to_string());

    let mut reg = RuntimeRegistry::load();
    reg.versions.insert(runtime_id.to_string(), ver_out.clone());
    reg.save()?;

    let msg = format!("Installed {} ({}) into {}", runtime_id, ver_out, venv_dir.display());
    set_install_state(state, runtime_id, "installed", 100, &msg, None).await;
    let entry = resolve_runtime_entry_sync(runtime_id, &reg);
    Ok(RuntimeActionResponse {
        success: true,
        runtime_id: runtime_id.to_string(),
        backend: Some("cuda".to_string()),
        version: Some(ver_out),
        binary_path: Some(py.to_string_lossy().to_string()),
        endpoint_url: None,
        message: msg,
        error: None,
        runtime: entry,
    })
}
