// =============================================================================
// Local Hugging Face SafeTensors Directory Detection
// =============================================================================
// Distinguishes local Hugging Face Text LLM directories (config.json +
// .safetensors shards) from Diffusers image/video pipelines and single-file
// diffusion weights.
// =============================================================================

use std::collections::HashMap;
use std::path::Path;

use crate::models::{DownloadRecord, LocalModel, ModelFamily};

fn is_diffusion_config_json(val: &serde_json::Value) -> bool {
    if let Some(cls) = val.get("_class_name").and_then(|v| v.as_str()) {
        let l = cls.to_ascii_lowercase();
        if l.contains("pipeline")
            || l.contains("diffusion")
            || l.contains("flux")
            || l.contains("unet")
            || l.contains("vae")
            || l.contains("autoencoder")
            || l.contains("controlnet")
            || l.contains("transformer2d")
            || l.contains("wan")
        {
            return true;
        }
    }
    if let Some(archs) = val.get("architectures").and_then(|v| v.as_array()) {
        for a in archs {
            if let Some(s) = a.as_str() {
                let l = s.to_ascii_lowercase();
                if l.contains("diffusion")
                    || l.contains("unet")
                    || l.contains("flux")
                    || l.contains("cliptextmodel")
                    || l.contains("t5encoder")
                    || l.contains("vae")
                {
                    return true;
                }
            }
        }
    }
    false
}

fn is_text_llm_config(val: &serde_json::Value, dir: &Path) -> bool {
    if is_diffusion_config_json(val) {
        return false;
    }

    if let Some(archs) = val.get("architectures").and_then(|v| v.as_array()) {
        for a in archs {
            if let Some(s) = a.as_str() {
                let l = s.to_ascii_lowercase();
                if l.ends_with("forcausallm")
                    || l.ends_with("lmheadmodel")
                    || l.ends_with("forconditionalgeneration")
                {
                    return true;
                }
            }
        }
    }

    let mt = val
        .get("model_type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let known_llm_mt = [
        "llama", "qwen", "gemma", "mistral", "mixtral", "phi", "deepseek",
        "starcoder", "cohere", "olmo", "granite", "internlm", "yi", "baichuan",
        "falcon", "glm", "chatglm", "gpt", "mpt", "bloom", "smollm", "nemotron",
        "command", "exaone", "minimax", "mamba", "jamba", "bonsai",
    ];
    if known_llm_mt.iter().any(|k| mt.contains(k)) {
        return true;
    }

    let has_transformer_fields = val.get("vocab_size").is_some()
        && val.get("hidden_size").is_some()
        && val.get("num_hidden_layers").is_some();
    let has_tokenizer = dir.join("tokenizer.json").is_file()
        || dir.join("tokenizer_config.json").is_file();

    has_transformer_fields && has_tokenizer
}

fn format_hf_size(bytes: u64) -> String {
    const GB: u64 = 1_073_741_824;
    const MB: u64 = 1_048_576;
    if bytes >= GB {
        format!("{:.1} GB", bytes as f64 / GB as f64)
    } else {
        format!("{:.1} MB", bytes as f64 / MB as f64)
    }
}

/// Inspect `dir` and return `Some(LocalModel)` if it is a Hugging Face LLM directory
/// containing `config.json` and one or more complete `.safetensors` weight files.
pub fn detect_hf_model_directory(
    root: &Path,
    dir: &Path,
    _manifest: &HashMap<String, DownloadRecord>,
) -> Option<LocalModel> {
    // Never treat the top-level models root or canonical category folders as a single model dir
    let dir_name = dir.file_name()?.to_string_lossy().to_string();
    let dir_name_l = dir_name.to_ascii_lowercase();
    if matches!(
        dir_name_l.as_str(),
        "llm" | "image" | "video" | "music" | "audio" | "components" | "vae" | "encoders" | "mmproj" | "loras"
    ) {
        return None;
    }

    // Diffusers pipelines contain model_index.json -> not a TextLlm hf_safetensors folder
    if dir.join("model_index.json").is_file() {
        return None;
    }

    let config_path = dir.join("config.json");
    if !config_path.is_file() {
        return None;
    }

    let config_raw = std::fs::read_to_string(&config_path).ok()?;
    let config_val: serde_json::Value = serde_json::from_str(&config_raw).ok()?;
    if !is_text_llm_config(&config_val, dir) {
        return None;
    }

    let mut safetensors_count = 0usize;
    let mut total_bytes = 0u64;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let fname = p.file_name().unwrap_or_default().to_string_lossy();
        if fname.ends_with(".safetensors") {
            let aria2 = dir.join(format!("{}.aria2", fname));
            if aria2.exists() {
                return None;
            }
            safetensors_count += 1;
            total_bytes += std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        }
    }

    if safetensors_count == 0 {
        return None;
    }

    let rel_path = dir
        .strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| dir_name.clone());

    let architecture = config_val
        .get("model_type")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            config_val
                .get("architectures")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
        .unwrap_or_else(|| "transformers".to_string());

    let max_context_length = config_val
        .get("max_position_embeddings")
        .and_then(|v| v.as_u64())
        .map(|n| n as u32);

    let total_layers = config_val
        .get("num_hidden_layers")
        .and_then(|v| v.as_u64())
        .map(|n| n as u32);

    let quant_method = config_val
        .get("quantization_config")
        .and_then(|q| q.get("quant_method"))
        .and_then(|v| v.as_str())
        .map(|s| format!("hf_safetensors ({})", s.to_ascii_uppercase()))
        .unwrap_or_else(|| "hf_safetensors".to_string());

    Some(LocalModel {
        name: dir_name,
        path: dir.to_string_lossy().to_string(),
        relative_path: Some(rel_path),
        modality: Some("llm".to_string()),
        component_role: None,
        size_bytes: total_bytes,
        size_display: format_hf_size(total_bytes),
        max_context_length,
        total_layers,
        architecture,
        quantization: quant_method,
        format: Some("hf_safetensors".to_string()),
        model_family: ModelFamily::TextLlm,
        reasoning_capabilities: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_hf_llm_directory_and_ignores_diffusion_folders() {
        let root = std::env::temp_dir().join(format!("exovon_hf_dir_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);

        // 1. Valid HF LLM directory (e.g. Qwen3-8B-HF)
        let llm_dir = root.join("Qwen3-8B-HF");
        std::fs::create_dir_all(&llm_dir).unwrap();
        std::fs::write(
            llm_dir.join("config.json"),
            r#"{"model_type":"qwen3","architectures":["Qwen3ForCausalLM"],"max_position_embeddings":32768,"num_hidden_layers":36}"#,
        ).unwrap();
        std::fs::write(llm_dir.join("model-00001-of-00002.safetensors"), vec![0u8; 64]).unwrap();
        std::fs::write(llm_dir.join("model-00002-of-00002.safetensors"), vec![0u8; 64]).unwrap();

        let detected = detect_hf_model_directory(&root, &llm_dir, &HashMap::new()).unwrap();
        assert_eq!(detected.model_family, ModelFamily::TextLlm);
        assert_eq!(detected.modality.as_deref(), Some("llm"));
        assert_eq!(detected.format.as_deref(), Some("hf_safetensors"));
        assert_eq!(detected.quantization, "hf_safetensors");
        assert_eq!(detected.architecture, "qwen3");
        assert_eq!(detected.max_context_length, Some(32768));
        assert_eq!(detected.total_layers, Some(36));
        assert_eq!(detected.size_bytes, 128);

        // 2. Diffusers folder with model_index.json -> must NOT be classified as TextLlm
        let diff_dir = root.join("FLUX.1-dev");
        std::fs::create_dir_all(&diff_dir).unwrap();
        std::fs::write(diff_dir.join("model_index.json"), r#"{"_class_name":"FluxPipeline"}"#).unwrap();
        std::fs::write(diff_dir.join("config.json"), r#"{"_class_name":"FluxTransformer2DModel"}"#).unwrap();
        std::fs::write(diff_dir.join("diffusion_pytorch_model.safetensors"), vec![0u8; 32]).unwrap();
        assert!(detect_hf_model_directory(&root, &diff_dir, &HashMap::new()).is_none());

        let _ = std::fs::remove_dir_all(&root);
    }
}
