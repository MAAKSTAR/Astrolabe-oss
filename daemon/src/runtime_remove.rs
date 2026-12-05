// =============================================================================
// Runtime Selection & Removal (Multi-Backend, Python venv, External, Local)
// =============================================================================

use std::fs;
use std::path::Path;
use std::sync::Arc;

use crate::runtime_catalog::resolve_runtime_entry_sync;
use crate::runtime_installer::unload_if_active_runtime;
use crate::runtime_paths::{
    exovon_home_dir, find_installed_llama_backends, normalize_runtime_id, resolve_daemon_bin_dir,
    runtime_backend_dir, venvs_root_dir,
};
use crate::runtime_types::{
    RemoveRuntimeRequest, RuntimeActionResponse, RuntimeRegistry, SelectRuntimeRequest,
};
use crate::AppState;

pub async fn select_runtime(req: SelectRuntimeRequest) -> Result<RuntimeActionResponse, String> {
    let runtime_id = normalize_runtime_id(&req.runtime_id);
    let mut reg = RuntimeRegistry::load();
    if resolve_runtime_entry_sync(&runtime_id, &reg).is_none() {
        return Err(format!("Unknown runtime_id '{}'", runtime_id));
    }
    reg.default_runtime_id = runtime_id.clone();
    if let Some(ref b) = req.backend {
        let trimmed = b.trim().to_ascii_lowercase();
        if !trimmed.is_empty() {
            reg.selected_backends.insert(runtime_id.clone(), trimmed);
        }
    }
    reg.save()?;
    let entry = resolve_runtime_entry_sync(&runtime_id, &reg);
    let sel_backend = entry.as_ref().and_then(|e| e.selected_backend.clone());
    Ok(RuntimeActionResponse {
        success: true,
        runtime_id: runtime_id.clone(),
        backend: sel_backend,
        version: entry.as_ref().and_then(|e| e.active_version.clone()),
        binary_path: entry.as_ref().and_then(|e| e.binary_path.clone()),
        endpoint_url: entry.as_ref().and_then(|e| e.endpoint_url.clone()),
        message: format!("Selected '{}' as default runtime.", runtime_id),
        error: None,
        runtime: entry,
    })
}

pub fn remove_runtime_with_paths(
    reg: &mut RuntimeRegistry,
    runtime_id: &str,
    backend_opt: Option<&str>,
    primary_base: &Path,
    fallback_base: &Path,
    venvs_dir: &Path,
) -> Result<(), String> {
    let backend_norm = backend_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    let is_external = backend_norm.as_deref() == Some("http")
        || reg.external_endpoints.contains_key(runtime_id)
        || matches!(runtime_id, "ollama" | "lmstudio");
    let is_local =
        backend_norm.as_deref() == Some("local") || reg.local_binaries.contains_key(runtime_id);
    let is_python = matches!(runtime_id, "vllm" | "sglang");
    let is_custom_release = reg.custom_releases.contains_key(runtime_id);

    let remove_whole_runtime =
        backend_norm.is_none() || is_external || is_local || is_python || is_custom_release;

    if remove_whole_runtime {
        for dir in [
            primary_base.join("runtimes").join(runtime_id),
            fallback_base.join(runtime_id),
            venvs_dir.join(runtime_id),
        ] {
            if dir.exists() {
                fs::remove_dir_all(&dir)
                    .map_err(|e| format!("Failed removing {}: {}", dir.display(), e))?;
            }
        }
        reg.selected_backends.remove(runtime_id);
        reg.versions
            .retain(|k, _| k != runtime_id && !k.starts_with(&format!("{}:", runtime_id)));
        reg.external_endpoints.remove(runtime_id);
        reg.local_binaries.remove(runtime_id);
        reg.custom_releases.remove(runtime_id);
        if reg.default_runtime_id == runtime_id {
            reg.default_runtime_id = "llama-cpp".to_string();
        }
    } else if let Some(ref backend) = backend_norm {
        for dir in [
            runtime_backend_dir(primary_base, runtime_id, backend),
            fallback_base.join(runtime_id).join(backend),
        ] {
            if dir.exists() {
                fs::remove_dir_all(&dir)
                    .map_err(|e| format!("Failed removing {}: {}", dir.display(), e))?;
            }
        }
        reg.versions
            .remove(&RuntimeRegistry::version_key(runtime_id, Some(backend)));
        if reg
            .selected_backends
            .get(runtime_id)
            .map(|s| s == backend)
            .unwrap_or(false)
        {
            reg.selected_backends.remove(runtime_id);
        }
        if reg.default_runtime_id == runtime_id
            && find_installed_llama_backends(primary_base, fallback_base, runtime_id).is_empty()
        {
            reg.default_runtime_id = "llama-cpp".to_string();
        }
    }

    Ok(())
}

pub async fn remove_runtime(
    state: &Arc<AppState>,
    req: RemoveRuntimeRequest,
) -> Result<RuntimeActionResponse, String> {
    let runtime_id = normalize_runtime_id(&req.runtime_id);
    unload_if_active_runtime(state, &runtime_id).await;

    let mut reg = RuntimeRegistry::load();
    let backend_opt = req
        .backend
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    let primary_base = resolve_daemon_bin_dir();
    let fallback_base = exovon_home_dir().join("runtimes");
    let venvs_dir = venvs_root_dir();

    remove_runtime_with_paths(
        &mut reg,
        &runtime_id,
        backend_opt.as_deref(),
        &primary_base,
        &fallback_base,
        &venvs_dir,
    )?;

    reg.save()?;
    state.runtime_install_states.write().await.remove(&runtime_id);
    let entry = resolve_runtime_entry_sync(&runtime_id, &reg);

    Ok(RuntimeActionResponse {
        success: true,
        runtime_id: runtime_id.clone(),
        backend: backend_opt,
        version: None,
        binary_path: None,
        endpoint_url: None,
        message: format!("Removed runtime '{}'.", runtime_id),
        error: None,
        runtime: entry,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime_types::{CustomReleaseRecord, ExternalEndpointRecord, LocalBinaryRecord};

    #[test]
    fn removes_external_local_vllm_and_custom_even_when_backend_passed() {
        let root = std::env::temp_dir().join(format!("exovon_remove_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let primary = root.join("bin");
        let fallback = root.join("fb");
        let venvs = root.join("venvs");

        fs::create_dir_all(venvs.join("vllm/bin")).unwrap();
        fs::write(venvs.join("vllm/bin/python3"), "stub").unwrap();
        let cust_dir = runtime_backend_dir(&primary, "my-fork", "vulkan");
        fs::create_dir_all(&cust_dir).unwrap();
        fs::write(cust_dir.join("llama-server"), "stub").unwrap();

        let mut reg = RuntimeRegistry::default();
        reg.external_endpoints.insert(
            "ollama".into(),
            ExternalEndpointRecord {
                id: "ollama".into(),
                name: "Ollama".into(),
                endpoint_url: "http://127.0.0.1:11434".into(),
                kind: "external_openai".into(),
                supported_formats: vec!["ollama".into()],
            },
        );
        reg.local_binaries.insert(
            "my-local".into(),
            LocalBinaryRecord {
                id: "my-local".into(),
                name: "Local".into(),
                binary_path: "/tmp/llama-server".into(),
                kind: "llama_cpp".into(),
                version: Some("b1".into()),
            },
        );
        reg.custom_releases.insert(
            "my-fork".into(),
            CustomReleaseRecord {
                id: "my-fork".into(),
                name: "Fork".into(),
                repo_or_url: "https://example.com/fork.tar.gz".into(),
                backend: "vulkan".into(),
            },
        );
        reg.versions.insert("vllm".into(), "0.8.0".into());
        reg.versions.insert("ollama".into(), "connected".into());
        reg.versions.insert("my-local".into(), "b1".into());
        reg.versions.insert("my-fork:vulkan".into(), "custom".into());
        reg.default_runtime_id = "my-fork".into();

        // 1. External endpoint with backend="http"
        remove_runtime_with_paths(&mut reg, "ollama", Some("http"), &primary, &fallback, &venvs).unwrap();
        assert!(!reg.external_endpoints.contains_key("ollama"));
        assert!(!reg.versions.contains_key("ollama"));

        // 2. Local binary with backend="local"
        remove_runtime_with_paths(&mut reg, "my-local", Some("local"), &primary, &fallback, &venvs).unwrap();
        assert!(!reg.local_binaries.contains_key("my-local"));
        assert!(!reg.versions.contains_key("my-local"));

        // 3. vLLM with backend="cuda"
        remove_runtime_with_paths(&mut reg, "vllm", Some("cuda"), &primary, &fallback, &venvs).unwrap();
        assert!(!venvs.join("vllm").exists());
        assert!(!reg.versions.contains_key("vllm"));

        // 4. Custom release with backend="vulkan" (and resets default_runtime_id)
        remove_runtime_with_paths(&mut reg, "my-fork", Some("vulkan"), &primary, &fallback, &venvs).unwrap();
        assert!(!reg.custom_releases.contains_key("my-fork"));
        assert!(!cust_dir.exists());
        assert_eq!(reg.default_runtime_id, "llama-cpp");

        let _ = fs::remove_dir_all(&root);
    }
}
