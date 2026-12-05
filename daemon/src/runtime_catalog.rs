// =============================================================================
// Universal Multi-Runtime Catalog Builder
// =============================================================================

use std::collections::HashMap;
use std::path::Path;

use crate::hardware::{self, HardwareInfo};
use crate::llama_server::LlamaServerEngine;
use crate::runtime_paths::{
    exovon_home_dir, find_installed_llama_backends, is_python_pkg_installed, normalize_runtime_id,
    recommended_llama_backend, resolve_daemon_bin_dir, supported_llama_backends, venvs_root_dir,
};
use crate::runtime_types::{
    DetectedHardwareDto, RuntimeCapabilities, RuntimeCatalogEntry, RuntimeInstallState,
    RuntimeRegistry, RuntimesListResponse,
};
use crate::AppState;

pub fn build_runtime_catalog_with_paths(
    os: &str,
    arch: &str,
    hw: &HardwareInfo,
    registry: &RuntimeRegistry,
    install_states: &HashMap<String, RuntimeInstallState>,
    base_bin_dir: &Path,
    fallback_runtimes_dir: &Path,
    venvs_dir: &Path,
    legacy_llama_bin: Option<&Path>,
) -> Vec<RuntimeCatalogEntry> {
    let rec_backend = recommended_llama_backend(os, arch, hw);
    let llama_backends = supported_llama_backends(os, arch);
    let mut entries = Vec::new();

    let llama_specs = [
        (
            "llama-cpp",
            "llama.cpp (Upstream)",
            "ggml-org/llama.cpp",
            "Official upstream llama.cpp server supporting GGUF models across CUDA, Vulkan, ROCm, SYCL, Metal, and CPU.",
            vec!["gguf"],
            true,
        ),
        (
            "prismml-llama",
            "PrismML llama.cpp (Bonsai PTQ1_0)",
            "PrismML-Eng/llama.cpp",
            "PrismML fork of llama.cpp with native 1-bit PTQ1_0 / PQ2_0 Bonsai quantization kernels.",
            vec!["gguf", "ptq1_0", "pq2_0"],
            false,
        ),
        (
            "ik-llama",
            "ik_llama.cpp",
            "ikawrakow/ik_llama.cpp",
            "High-throughput llama.cpp fork optimized for IQ quants, MoE offloading, and DeepSeek/MLA.",
            vec!["gguf", "iq_quants"],
            false,
        ),
    ];

    for (id, name, repo, desc, formats, rec_hw) in llama_specs {
        let mut backend_map = find_installed_llama_backends(base_bin_dir, fallback_runtimes_dir, id);
        if id == "llama-cpp" && backend_map.is_empty() {
            if let Some(leg) = legacy_llama_bin {
                if leg.is_file() {
                    backend_map.insert(rec_backend.to_string(), leg.to_path_buf());
                }
            }
        }
        let mut installed_backends: Vec<String> = backend_map.keys().cloned().collect();
        installed_backends.sort();

        let selected_backend = registry
            .selected_backends
            .get(id)
            .cloned()
            .filter(|b| llama_backends.contains(b) || backend_map.contains_key(b))
            .or_else(|| installed_backends.first().cloned())
            .or_else(|| Some(rec_backend.to_string()));

        let active_bin = selected_backend
            .as_ref()
            .and_then(|b| backend_map.get(b))
            .or_else(|| backend_map.values().next())
            .map(|p| p.to_string_lossy().to_string());

        let active_version = selected_backend
            .as_ref()
            .and_then(|b| registry.versions.get(&RuntimeRegistry::version_key(id, Some(b))))
            .or_else(|| registry.versions.get(id))
            .cloned();

        entries.push(RuntimeCatalogEntry {
            id: id.to_string(),
            name: name.to_string(),
            kind: "llama_cpp".to_string(),
            repo_or_url: repo.to_string(),
            description: desc.to_string(),
            source_type: "github_release".to_string(),
            backends: llama_backends.clone(),
            selected_backend,
            installed: !installed_backends.is_empty(),
            installed_backends,
            active_version,
            binary_path: active_bin,
            endpoint_url: None,
            supported_formats: formats.into_iter().map(String::from).collect(),
            recommended_for_hardware: rec_hw,
            capabilities: RuntimeCapabilities::llama_cpp(),
            install_state: install_states.get(id).cloned(),
        });
    }

    append_python_entries(&mut entries, os, hw, registry, install_states, venvs_dir);
    append_external_and_custom_entries(
        &mut entries,
        registry,
        install_states,
        base_bin_dir,
        fallback_runtimes_dir,
    );
    entries
}

fn append_python_entries(
    entries: &mut Vec<RuntimeCatalogEntry>,
    os: &str,
    hw: &HardwareInfo,
    registry: &RuntimeRegistry,
    install_states: &HashMap<String, RuntimeInstallState>,
    venvs_dir: &Path,
) {
    let py_backends = if hw.has_nvidia {
        vec!["cuda".to_string(), "cpu".to_string()]
    } else {
        vec!["cuda".to_string(), "rocm".to_string(), "cpu".to_string()]
    };
    let py_specs = [
        (
            "vllm",
            "vLLM",
            "vllm",
            "vllm-project/vllm",
            "High-throughput PagedAttention OpenAI server for Hugging Face SafeTensors, AWQ, GPTQ, and FP8 models.",
        ),
        (
            "sglang",
            "SGLang",
            "sglang",
            "sgl-project/sglang",
            "RadixAttention fast serving runtime for Hugging Face SafeTensors and structured tool calling.",
        ),
    ];

    for (id, name, kind, repo, desc) in py_specs {
        let bin_opt = is_python_pkg_installed(&venvs_dir.join(id), id);
        let installed = bin_opt.is_some();
        let selected_backend = registry
            .selected_backends
            .get(id)
            .cloned()
            .or_else(|| py_backends.first().cloned());
        entries.push(RuntimeCatalogEntry {
            id: id.to_string(),
            name: name.to_string(),
            kind: kind.to_string(),
            repo_or_url: repo.to_string(),
            description: desc.to_string(),
            source_type: "python_uv".to_string(),
            backends: py_backends.clone(),
            selected_backend: selected_backend.clone(),
            installed,
            installed_backends: if installed {
                vec![selected_backend.unwrap_or_else(|| "cuda".to_string())]
            } else {
                vec![]
            },
            active_version: registry.versions.get(id).cloned(),
            binary_path: bin_opt.map(|p| p.to_string_lossy().to_string()),
            endpoint_url: None,
            supported_formats: vec![
                "hf_safetensors".into(),
                "awq".into(),
                "gptq".into(),
                "fp8".into(),
            ],
            recommended_for_hardware: hw.has_nvidia && os == "linux",
            capabilities: RuntimeCapabilities::vllm_or_sglang(),
            install_state: install_states.get(id).cloned(),
        });
    }
}

fn append_external_and_custom_entries(
    entries: &mut Vec<RuntimeCatalogEntry>,
    registry: &RuntimeRegistry,
    install_states: &HashMap<String, RuntimeInstallState>,
    base_bin_dir: &Path,
    fallback_runtimes_dir: &Path,
) {
    let ext_defaults = [
        (
            "ollama",
            "Ollama (External)",
            "http://127.0.0.1:11434",
            "Connect to a local or remote Ollama server via its OpenAI-compatible /v1 endpoint.",
            vec!["ollama".to_string(), "gguf".to_string()],
        ),
        (
            "lmstudio",
            "LM Studio (External)",
            "http://127.0.0.1:1234",
            "Connect to a local LM Studio server via its OpenAI-compatible /v1 endpoint.",
            vec!["gguf".to_string(), "mlx".to_string()],
        ),
    ];

    for (id, name, default_url, desc, fmts) in ext_defaults {
        let reg = registry.external_endpoints.get(id);
        let installed = reg.is_some();
        let ep = reg
            .map(|r| r.endpoint_url.clone())
            .unwrap_or_else(|| default_url.to_string());
        entries.push(RuntimeCatalogEntry {
            id: id.to_string(),
            name: reg.map(|r| r.name.clone()).unwrap_or_else(|| name.to_string()),
            kind: "external_openai".to_string(),
            repo_or_url: ep.clone(),
            description: desc.to_string(),
            source_type: "external_url".to_string(),
            backends: vec!["http".to_string()],
            selected_backend: Some("http".to_string()),
            installed,
            installed_backends: if installed { vec!["http".to_string()] } else { vec![] },
            active_version: registry.versions.get(id).cloned(),
            binary_path: None,
            endpoint_url: if installed { Some(ep) } else { None },
            supported_formats: fmts,
            recommended_for_hardware: false,
            capabilities: RuntimeCapabilities::external_openai(),
            install_state: install_states.get(id).cloned(),
        });
    }

    for (id, ext) in &registry.external_endpoints {
        if id == "ollama" || id == "lmstudio" {
            continue;
        }
        entries.push(RuntimeCatalogEntry {
            id: id.clone(),
            name: ext.name.clone(),
            kind: ext.kind.clone(),
            repo_or_url: ext.endpoint_url.clone(),
            description: format!("Custom OpenAI-compatible endpoint ({}).", ext.endpoint_url),
            source_type: "external_url".to_string(),
            backends: vec!["http".to_string()],
            selected_backend: Some("http".to_string()),
            installed: true,
            installed_backends: vec!["http".to_string()],
            active_version: registry.versions.get(id).cloned(),
            binary_path: None,
            endpoint_url: Some(ext.endpoint_url.clone()),
            supported_formats: if ext.supported_formats.is_empty() {
                vec!["openai".to_string()]
            } else {
                ext.supported_formats.clone()
            },
            recommended_for_hardware: false,
            capabilities: RuntimeCapabilities::external_openai(),
            install_state: install_states.get(id).cloned(),
        });
    }

    for (id, loc) in &registry.local_binaries {
        let exists = Path::new(&loc.binary_path).is_file();
        entries.push(RuntimeCatalogEntry {
            id: id.clone(),
            name: loc.name.clone(),
            kind: loc.kind.clone(),
            repo_or_url: loc.binary_path.clone(),
            description: format!("Custom local runtime binary at {}.", loc.binary_path),
            source_type: "local_binary".to_string(),
            backends: vec!["local".to_string()],
            selected_backend: Some("local".to_string()),
            installed: exists,
            installed_backends: if exists { vec!["local".to_string()] } else { vec![] },
            active_version: loc.version.clone().or_else(|| registry.versions.get(id).cloned()),
            binary_path: Some(loc.binary_path.clone()),
            endpoint_url: None,
            supported_formats: vec!["gguf".to_string()],
            recommended_for_hardware: false,
            capabilities: RuntimeCapabilities::llama_cpp(),
            install_state: install_states.get(id).cloned(),
        });
    }

    for (id, cust) in &registry.custom_releases {
        let backend_map = find_installed_llama_backends(base_bin_dir, fallback_runtimes_dir, id);
        let mut installed_backends: Vec<String> = backend_map.keys().cloned().collect();
        installed_backends.sort();
        let active_bin = backend_map
            .get(&cust.backend)
            .or_else(|| backend_map.values().next())
            .map(|p| p.to_string_lossy().to_string());
        entries.push(RuntimeCatalogEntry {
            id: id.clone(),
            name: cust.name.clone(),
            kind: "llama_cpp".to_string(),
            repo_or_url: cust.repo_or_url.clone(),
            description: format!("Custom release archive ({}).", cust.repo_or_url),
            source_type: "github_release".to_string(),
            backends: vec![cust.backend.clone()],
            selected_backend: Some(cust.backend.clone()),
            installed: !installed_backends.is_empty(),
            installed_backends,
            active_version: registry.versions.get(id).cloned(),
            binary_path: active_bin,
            endpoint_url: None,
            supported_formats: vec!["gguf".to_string(), "ptq1_0".to_string()],
            recommended_for_hardware: false,
            capabilities: RuntimeCapabilities::llama_cpp(),
            install_state: install_states.get(id).cloned(),
        });
    }
}

pub async fn build_runtimes_response(state: &AppState) -> RuntimesListResponse {
    let hw = hardware::detect();
    let registry = RuntimeRegistry::load();
    let install_states = state.runtime_install_states.read().await.clone();
    let active_runtime_id = state.active_runtime_id.read().await.clone();
    let base_bin = resolve_daemon_bin_dir();
    let fallback_rt = exovon_home_dir().join("runtimes");
    let venvs = venvs_root_dir();
    let legacy_bin = LlamaServerEngine::binary_path();

    let runtimes = build_runtime_catalog_with_paths(
        std::env::consts::OS,
        std::env::consts::ARCH,
        &hw,
        &registry,
        &install_states,
        &base_bin,
        &fallback_rt,
        &venvs,
        legacy_bin.as_deref(),
    );

    RuntimesListResponse {
        default_runtime_id: normalize_runtime_id(&registry.default_runtime_id),
        active_runtime_id,
        detected_hardware: DetectedHardwareDto {
            gpu: hw.gpu_description,
            backend_recommendation: hw.backend_recommendation,
            has_nvidia: hw.has_nvidia,
            unified_memory: hw.unified_memory,
        },
        runtimes,
    }
}

pub fn resolve_runtime_entry_sync(
    runtime_id: &str,
    registry: &RuntimeRegistry,
) -> Option<RuntimeCatalogEntry> {
    let hw = hardware::detect();
    let norm = normalize_runtime_id(runtime_id);
    let base_bin = resolve_daemon_bin_dir();
    let fallback_rt = exovon_home_dir().join("runtimes");
    let venvs = venvs_root_dir();
    let legacy_bin = LlamaServerEngine::binary_path();
    build_runtime_catalog_with_paths(
        std::env::consts::OS,
        std::env::consts::ARCH,
        &hw,
        registry,
        &HashMap::new(),
        &base_bin,
        &fallback_rt,
        &venvs,
        legacy_bin.as_deref(),
    )
    .into_iter()
    .find(|e| e.id == norm)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime_paths::runtime_backend_dir;

    fn fake_hw(has_nvidia: bool, gpu: &str, rec: &str, unified: bool) -> HardwareInfo {
        HardwareInfo {
            cpu_name: "Test CPU".into(),
            cpu_threads: 8,
            total_memory_gb: 32.0,
            gpu_description: gpu.into(),
            has_nvidia,
            backend_recommendation: rec.into(),
            unified_memory: unified,
        }
    }

    #[test]
    fn catalog_matches_gpu_recommendations_and_side_by_side_installs() {
        let root = std::env::temp_dir().join(format!("exovon_catalog_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let bin_dir = root.join("bin");
        let fb_dir = root.join("fb_runtimes");
        let venvs = root.join("venvs");

        let prism_vk = runtime_backend_dir(&bin_dir, "prismml-llama", "vulkan");
        std::fs::create_dir_all(&prism_vk).unwrap();
        std::fs::write(prism_vk.join(LlamaServerEngine::binary_name()), "stub").unwrap();

        let intel_hw = fake_hw(false, "Intel Arc A770", "Vulkan (llama.cpp recommended)", false);
        assert_eq!(recommended_llama_backend("linux", "x86_64", &intel_hw), "vulkan");

        let nv_hw = fake_hw(true, "NVIDIA RTX 5090", "CUDA (SGLang recommended)", false);
        assert_eq!(recommended_llama_backend("linux", "x86_64", &nv_hw), "cuda");

        let entries = build_runtime_catalog_with_paths(
            "linux",
            "x86_64",
            &nv_hw,
            &RuntimeRegistry::default(),
            &HashMap::new(),
            &bin_dir,
            &fb_dir,
            &venvs,
            None,
        );
        let vllm = entries.iter().find(|e| e.id == "vllm").unwrap();
        assert!(vllm.recommended_for_hardware);
        assert!(!vllm.capabilities.supports_repeat_penalty);
        assert!(vllm.capabilities.supports_tp);

        let prism = entries.iter().find(|e| e.id == "prismml-llama").unwrap();
        assert!(prism.installed);
        assert_eq!(prism.installed_backends, vec!["vulkan".to_string()]);
        assert!(prism.supported_formats.contains(&"ptq1_0".to_string()));

        let _ = std::fs::remove_dir_all(&root);
    }
}
