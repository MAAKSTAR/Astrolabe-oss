// =============================================================================
// Runtime Directory, Backend & Path Resolution Helpers
// =============================================================================

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::hardware::HardwareInfo;
use crate::llama_server::LlamaServerEngine;

pub fn normalize_runtime_id(id: &str) -> String {
    let trimmed = id.trim().to_ascii_lowercase();
    match trimmed.as_str() {
        "llama_cpp" | "llama.cpp" | "llama-cpp" | "upstream" | "ggml-org/llama.cpp" => {
            "llama-cpp".to_string()
        }
        "prismml" | "prismml_llama" | "prismml-llama" | "prismml-eng/llama.cpp" | "bonsai" => {
            "prismml-llama".to_string()
        }
        "ik_llama" | "ik-llama" | "ik_llama.cpp" | "ikawrakow/ik_llama.cpp" => {
            "ik-llama".to_string()
        }
        "vllm" | "vllm-project/vllm" => "vllm".to_string(),
        "sglang" | "sgl-project/sglang" => "sglang".to_string(),
        "ollama" => "ollama".to_string(),
        "lmstudio" | "lm-studio" | "lm_studio" => "lmstudio".to_string(),
        other => other.replace(' ', "-"),
    }
}

pub fn exovon_home_dir() -> PathBuf {
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        PathBuf::from(home).join(".exovon")
    } else {
        std::env::temp_dir().join(".exovon")
    }
}

pub fn venvs_root_dir() -> PathBuf {
    exovon_home_dir().join("venvs")
}

/// Resolve the base directory where `runtimes/<runtime_id>/<backend>/` lives.
pub fn resolve_daemon_bin_dir() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            let p_str = parent.to_string_lossy();
            let is_cargo_build = p_str.contains("cargo_target")
                || p_str.contains("/target/debug")
                || p_str.contains("/target/release")
                || p_str.ends_with("/deps");
            if !is_cargo_build && !p_str.starts_with("/usr/") {
                return parent.to_path_buf();
            }
        }
    }
    for rel in ["daemon/bin", "bin"] {
        let p = PathBuf::from(rel);
        if p.is_dir() {
            return p;
        }
    }
    if let Some(existing) = LlamaServerEngine::binary_path() {
        if let Some(parent) = existing.parent() {
            if !parent.to_string_lossy().starts_with("/usr/") {
                return parent.to_path_buf();
            }
        }
    }
    exovon_home_dir().join("bin")
}

pub fn runtime_backend_dir(base_bin_dir: &Path, runtime_id: &str, backend: &str) -> PathBuf {
    base_bin_dir
        .join("runtimes")
        .join(runtime_id)
        .join(backend)
}

pub fn writable_runtime_backend_dir(runtime_id: &str, backend: &str) -> PathBuf {
    let primary = runtime_backend_dir(&resolve_daemon_bin_dir(), runtime_id, backend);
    if std::fs::create_dir_all(&primary).is_ok() {
        return primary;
    }
    let fallback = exovon_home_dir()
        .join("runtimes")
        .join(runtime_id)
        .join(backend);
    let _ = std::fs::create_dir_all(&fallback);
    fallback
}

pub fn recommended_llama_backend(os: &str, arch: &str, hw: &HardwareInfo) -> &'static str {
    if os == "macos" {
        return "metal";
    }
    if arch == "aarch64" {
        return "cpu";
    }
    let gpu_l = hw.gpu_description.to_ascii_lowercase();
    let rec_l = hw.backend_recommendation.to_ascii_lowercase();
    if hw.has_nvidia {
        "cuda"
    } else if rec_l.contains("rocm") {
        "rocm"
    } else if rec_l.contains("sycl") {
        "sycl"
    } else if (!gpu_l.starts_with("cpu-only") && !gpu_l.is_empty() && !gpu_l.contains("unknown"))
        || rec_l.contains("vulkan")
    {
        "vulkan"
    } else {
        "cpu"
    }
}

pub fn supported_llama_backends(os: &str, arch: &str) -> Vec<String> {
    let list: &[&str] = match (os, arch) {
        ("macos", _) => &["metal", "cpu"],
        ("linux", "x86_64") | ("windows", "x86_64") => &["cuda", "vulkan", "rocm", "sycl", "cpu"],
        _ => &["cpu"],
    };
    list.iter().map(|s| s.to_string()).collect()
}

pub fn github_repo_for_runtime(runtime_id: &str) -> Option<&'static str> {
    match runtime_id {
        "llama-cpp" => Some("ggml-org/llama.cpp"),
        "prismml-llama" => Some("PrismML-Eng/llama.cpp"),
        "ik-llama" => Some("ikawrakow/ik_llama.cpp"),
        _ => None,
    }
}

pub fn find_installed_llama_backends(
    base_bin_dir: &Path,
    fallback_runtimes_dir: &Path,
    runtime_id: &str,
) -> HashMap<String, PathBuf> {
    let mut found = HashMap::new();
    let bin_name = LlamaServerEngine::binary_name();
    for root in [base_bin_dir.join("runtimes"), fallback_runtimes_dir.to_path_buf()] {
        let rt_dir = root.join(runtime_id);
        if let Ok(entries) = std::fs::read_dir(&rt_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    let backend = entry.file_name().to_string_lossy().to_string();
                    let candidate = p.join(bin_name);
                    if candidate.is_file() {
                        found.entry(backend).or_insert(candidate);
                    }
                }
            }
        }
    }
    found
}

pub fn find_venv_python(venv_dir: &Path) -> Option<PathBuf> {
    let unix = venv_dir.join("bin").join("python3");
    if unix.is_file() {
        return Some(unix);
    }
    let win = venv_dir.join("Scripts").join("python.exe");
    if win.is_file() {
        return Some(win);
    }
    None
}

pub fn is_python_pkg_installed(venv_dir: &Path, pkg: &str) -> Option<PathBuf> {
    let py = find_venv_python(venv_dir)?;
    let cli = if cfg!(windows) {
        venv_dir.join("Scripts").join(format!("{}.exe", pkg))
    } else {
        venv_dir.join("bin").join(pkg)
    };
    if cli.is_file() {
        return Some(cli);
    }
    let lib_dir = venv_dir.join("lib");
    if let Ok(entries) = std::fs::read_dir(&lib_dir) {
        for entry in entries.flatten() {
            let site_pkg = entry.path().join("site-packages").join(pkg);
            if site_pkg.is_dir() {
                return Some(py);
            }
        }
    }
    None
}
