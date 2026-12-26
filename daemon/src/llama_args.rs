// =============================================================================
// llama-server CLI Argument Builder & Validation
// =============================================================================
// Pure, unit-testable builder for `llama-server` process arguments, including
// Qwen4 PLE/N-Gram SSD offload (`--lazy-mode`, `--ple`, `-ot per_layer_token_embd=CPU`)
// and 2B MTP / N-Gram speculative decoding (`--spec-type`, `--spec-draft-n-*`, `-lcd`).
// =============================================================================

use std::path::Path;

const VALID_SPEC_TYPES: &[&str] = &[
    "draft-simple",
    "draft-eagle3",
    "draft-mtp",
    "draft-dflash",
    "draft-dspark",
    "draft-dflash2",
    "draft-lilicorr",
    "ngram-cache",
    "ngram-simple",
    "ngram-map-k",
    "ngram-map-k4v",
    "ngram-map-k4",
    "ngram-mod",
];

#[derive(Debug, Clone, Default)]
pub struct LlamaLoadOptions {
    pub model_path: String,
    pub port: u16,
    pub ctx_size: u32,
    pub n_gpu_layers: i32,
    pub n_threads: u32,
    pub n_batch: u32,
    pub n_ubatch: u32,
    pub flash_attn: bool,
    pub use_mmap: bool,
    pub no_kv_offload: bool,
    pub cache_type_k: Option<String>,
    pub cache_type_v: Option<String>,
    pub lazy_mode: Option<String>,
    pub offload_ple_to_cpu: Option<bool>,
    pub ple_path: Option<String>,
    pub override_tensor: Option<String>,
    pub speculative_type: Option<String>,
    pub spec_draft_model: Option<String>,
    pub spec_draft_n_gpu_layers: Option<i32>,
    pub spec_draft_n_max: Option<u32>,
    pub spec_draft_n_min: Option<u32>,
    pub lookup_cache_path: Option<String>,
    pub reasoning_mode: Option<String>,
    pub reasoning_effort: Option<String>,
    pub reasoning_budget: Option<i32>,
    pub mmproj_path: Option<String>,
    pub cache_ram_mib: Option<i32>,
}

/// Build the full `llama-server` CLI argument vector from `LlamaLoadOptions`.
pub fn build_llama_server_args(opts: &LlamaLoadOptions) -> Vec<String> {
    let mut args = vec![
        "-m".to_string(),
        opts.model_path.clone(),
        "--port".to_string(),
        opts.port.to_string(),
        "--host".to_string(),
        "127.0.0.1".to_string(),
        "-c".to_string(),
        opts.ctx_size.to_string(),
        "-np".to_string(),
        "1".to_string(),
    ];

    if opts.n_gpu_layers > 0 {
        args.push("-ngl".to_string());
        args.push(opts.n_gpu_layers.to_string());
    } else if opts.n_gpu_layers == 0 {
        args.push("-ngl".to_string());
        args.push("0".to_string());
        args.push("--device".to_string());
        args.push("none".to_string());
    } else {
        args.push("-ngl".to_string());
        args.push("999".to_string());
    }

    if opts.n_threads > 0 {
        args.push("-t".to_string());
        args.push(opts.n_threads.to_string());
    }
    if opts.n_batch > 0 {
        args.push("-b".to_string());
        args.push(opts.n_batch.to_string());
    }
    if opts.n_ubatch > 0 {
        args.push("-ub".to_string());
        args.push(opts.n_ubatch.to_string());
    }

    args.push("-fa".to_string());
    args.push(if opts.flash_attn { "on" } else { "off" }.to_string());

    if !opts.use_mmap {
        args.push("--load-mode".to_string());
        args.push("none".to_string());
    }
    if opts.no_kv_offload {
        args.push("--no-kv-offload".to_string());
    }
    if let Some(ref ctk) = opts.cache_type_k {
        let t = ctk.trim();
        if !t.is_empty() {
            args.push("-ctk".to_string());
            args.push(t.to_string());
        }
    }
    if let Some(ref ctv) = opts.cache_type_v {
        let t = ctv.trim();
        if !t.is_empty() {
            args.push("-ctv".to_string());
            args.push(t.to_string());
        }
    }

    append_ple_and_offload_args(opts, &mut args);
    append_mmproj_args(opts, &mut args);
    append_cache_args(opts, &mut args);
    append_speculative_args(opts, &mut args);
    append_reasoning_args(opts, &mut args);
    args
}

fn append_cache_args(opts: &LlamaLoadOptions, args: &mut Vec<String>) {
    // Cap llama-server host-RAM prompt-cache snapshots (upstream defaults to 8192 MiB)
    // so RAM does not grow up to 8 GB over multi-turn sessions while keeping Slot 0 fast.
    let cache_ram = opts.cache_ram_mib.unwrap_or(256);
    args.push("-cram".to_string());
    args.push(cache_ram.to_string());
}

fn append_mmproj_args(opts: &LlamaLoadOptions, args: &mut Vec<String>) {
    let Some(ref raw_mm) = opts.mmproj_path else {
        return;
    };
    let trimmed = raw_mm.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("off")
    {
        return;
    }
    if Path::new(trimmed).is_file() {
        args.push("--mmproj".to_string());
        args.push(trimmed.to_string());
    } else {
        tracing::warn!("Ignoring --mmproj '{}': file does not exist", trimmed);
    }
}

fn append_ple_and_offload_args(opts: &LlamaLoadOptions, args: &mut Vec<String>) {
    if let Some(ref raw_lazy) = opts.lazy_mode {
        let mode = raw_lazy.trim().to_ascii_lowercase();
        if matches!(mode.as_str(), "auto" | "on" | "off") {
            if opts.use_mmap {
                args.push("--lazy-mode".to_string());
                args.push(mode);
            } else if mode == "on" {
                tracing::warn!("Ignoring --lazy-mode on because use_mmap is false (mmap required)");
            }
        } else if !mode.is_empty() {
            tracing::warn!("Ignoring invalid lazy_mode '{}'", raw_lazy);
        }
    }

    if let Some(ref raw_ple) = opts.ple_path {
        let trimmed = raw_ple.trim();
        if !trimmed.is_empty() {
            if Path::new(trimmed).is_file() {
                args.push("--ple".to_string());
                args.push(trimmed.to_string());
            } else {
                tracing::warn!("Ignoring --ple '{}': file does not exist", trimmed);
            }
        }
    }

    let mut overrides: Vec<String> = opts
        .override_tensor
        .as_deref()
        .unwrap_or("")
        .split(|c: char| c == ',' || c.is_whitespace())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();

    if opts.offload_ple_to_cpu == Some(true) {
        let has_ple_override = overrides
            .iter()
            .any(|o| o.to_ascii_lowercase().starts_with("per_layer_token_embd="));
        if !has_ple_override {
            overrides.push("per_layer_token_embd=CPU".to_string());
        }
    }

    if !overrides.is_empty() {
        args.push("-ot".to_string());
        args.push(overrides.join(","));
    }
}

fn infer_spec_type_from_draft_path(draft_path: &str) -> &'static str {
    let lower = draft_path.to_ascii_lowercase();
    if lower.contains("dflash2") {
        "draft-dflash2"
    } else if lower.contains("dflash") {
        "draft-dflash"
    } else if lower.contains("dspark") {
        "draft-dspark"
    } else if lower.contains("eagle3") {
        "draft-eagle3"
    } else {
        "draft-simple"
    }
}

fn append_speculative_args(opts: &LlamaLoadOptions, args: &mut Vec<String>) {
    let draft_path_valid = opts
        .spec_draft_model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none"))
        .and_then(|p| if Path::new(p).is_file() { Some(p) } else {
            tracing::warn!("Ignoring --spec-draft-model '{}': file does not exist", p);
            None
        });

    let raw_spec = opts.speculative_type.as_deref().map(str::trim).unwrap_or("");
    let spec = if !raw_spec.is_empty() && !raw_spec.eq_ignore_ascii_case("none") {
        raw_spec.to_ascii_lowercase()
    } else if let Some(dp) = draft_path_valid {
        infer_spec_type_from_draft_path(dp).to_string()
    } else {
        return;
    };

    if !VALID_SPEC_TYPES.contains(&spec.as_str()) {
        tracing::warn!("Ignoring unsupported speculative_type '{}'", raw_spec);
        return;
    }

    args.push("--spec-type".to_string());
    args.push(spec.clone());

    if let Some(dp) = draft_path_valid {
        args.push("--spec-draft-model".to_string());
        args.push(dp.to_string());
        let draft_ngl = opts
            .spec_draft_n_gpu_layers
            .unwrap_or(if opts.n_gpu_layers == 0 { 0 } else { 999 });
        args.push("-ngld".to_string());
        args.push(if draft_ngl < 0 { 999 } else { draft_ngl }.to_string());
    }

    if let Some(n_max) = opts.spec_draft_n_max {
        args.push("--spec-draft-n-max".to_string());
        args.push(n_max.clamp(1, 32).to_string());
    }
    if let Some(n_min) = opts.spec_draft_n_min {
        args.push("--spec-draft-n-min".to_string());
        args.push(n_min.min(32).to_string());
    }
    if spec.starts_with("ngram-") {
        if let Some(ref lcd) = opts.lookup_cache_path {
            let trimmed = lcd.trim();
            if !trimmed.is_empty() {
                args.push("-lcd".to_string());
                args.push(trimmed.to_string());
            }
        }
    }
}

fn append_reasoning_args(opts: &LlamaLoadOptions, args: &mut Vec<String>) {
    let mode = opts
        .reasoning_mode
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();

    if mode == "on" || mode == "off" {
        args.push("--reasoning".to_string());
        args.push(mode.clone());
    } else if !mode.is_empty() && mode != "auto" {
        tracing::warn!("Ignoring invalid reasoning_mode '{}'", mode);
    }

    if mode == "off" {
        return;
    }

    if let Some(ref raw_effort) = opts.reasoning_effort {
        let effort = raw_effort.trim().to_ascii_lowercase();
        if matches!(
            effort.as_str(),
            "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
        ) {
            args.push("--reasoning-effort".to_string());
            args.push(effort);
        } else if !effort.is_empty() && effort != "auto" && effort != "default" {
            tracing::warn!("Ignoring invalid reasoning_effort '{}'", raw_effort);
        }
    }

    if let Some(budget) = opts.reasoning_budget {
        if budget >= -1 {
            args.push("--reasoning-budget".to_string());
            args.push(budget.to_string());
        } else {
            tracing::warn!("Ignoring invalid reasoning_budget {}", budget);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_opts() -> LlamaLoadOptions {
        LlamaLoadOptions {
            model_path: "/models/Qwen4-35B.gguf".into(),
            port: 47995,
            ctx_size: 32768,
            n_gpu_layers: -1,
            n_batch: 2048,
            n_ubatch: 512,
            flash_attn: true,
            use_mmap: true,
            ..Default::default()
        }
    }

    #[test]
    fn lazy_mode_requires_mmap_and_omits_on_when_disabled() {
        let mut opts = base_opts();
        opts.lazy_mode = Some("on".into());
        let with_mmap = build_llama_server_args(&opts);
        assert!(with_mmap.windows(2).any(|w| w == ["--lazy-mode", "on"]));

        opts.use_mmap = false;
        let without_mmap = build_llama_server_args(&opts);
        assert!(!without_mmap.iter().any(|a| a == "--lazy-mode"));
        assert!(without_mmap.windows(2).any(|w| w == ["--load-mode", "none"]));
    }

    #[test]
    fn merges_ple_cpu_override_without_duplicating() {
        let mut opts = base_opts();
        opts.offload_ple_to_cpu = Some(true);
        opts.override_tensor = Some("blk\\.0\\.ffn=CPU, per_layer_token_embd=CPU".into());
        let args = build_llama_server_args(&opts);
        let ot_idx = args.iter().position(|a| a == "-ot").unwrap();
        assert_eq!(args[ot_idx + 1], "blk\\.0\\.ffn=CPU,per_layer_token_embd=CPU");

        opts.override_tensor = Some("exps=CPU".into());
        let args2 = build_llama_server_args(&opts);
        let ot_idx2 = args2.iter().position(|a| a == "-ot").unwrap();
        assert_eq!(args2[ot_idx2 + 1], "exps=CPU,per_layer_token_embd=CPU");
    }

    #[test]
    fn emits_ple_when_file_exists_and_speculative_flags() {
        let tmp = std::env::temp_dir().join(format!("exovon_ple_test_{}.gguf_file", std::process::id()));
        std::fs::write(&tmp, b"stub").unwrap();

        let mut opts = base_opts();
        opts.ple_path = Some(tmp.to_string_lossy().to_string());
        opts.speculative_type = Some("draft-mtp".into());
        opts.spec_draft_n_max = Some(3);
        opts.spec_draft_n_min = Some(0);
        opts.lookup_cache_path = Some("/tmp/cache.bin".into());

        let args = build_llama_server_args(&opts);
        assert!(args.windows(2).any(|w| w == ["--ple", &tmp.to_string_lossy()]));
        assert!(args.windows(2).any(|w| w == ["--spec-type", "draft-mtp"]));
        assert!(args.windows(2).any(|w| w == ["--spec-draft-n-max", "3"]));
        assert!(args.windows(2).any(|w| w == ["--spec-draft-n-min", "0"]));
        assert!(!args.iter().any(|a| a == "-lcd"));

        opts.speculative_type = Some("ngram-cache".into());
        let ngram_args = build_llama_server_args(&opts);
        assert!(ngram_args.windows(2).any(|w| w == ["-lcd", "/tmp/cache.bin"]));

        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn emits_reasoning_flags_and_omits_effort_when_off() {
        let mut opts = base_opts();
        opts.reasoning_mode = Some("on".into());
        opts.reasoning_effort = Some("high".into());
        opts.reasoning_budget = Some(8192);
        let args = build_llama_server_args(&opts);
        assert!(args.windows(2).any(|w| w == ["--reasoning", "on"]));
        assert!(args.windows(2).any(|w| w == ["--reasoning-effort", "high"]));
        assert!(args.windows(2).any(|w| w == ["--reasoning-budget", "8192"]));

        opts.reasoning_mode = Some("off".into());
        let off_args = build_llama_server_args(&opts);
        assert!(off_args.windows(2).any(|w| w == ["--reasoning", "off"]));
        assert!(!off_args.iter().any(|a| a == "--reasoning-effort"));
        assert!(!off_args.iter().any(|a| a == "--reasoning-budget"));

        opts.reasoning_mode = Some("auto".into());
        opts.reasoning_effort = Some("auto".into());
        opts.reasoning_budget = None;
        let auto_args = build_llama_server_args(&opts);
        assert!(!auto_args.iter().any(|a| a == "--reasoning"));
        assert!(!auto_args.iter().any(|a| a == "--reasoning-effort"));
    }

    #[test]
    fn emits_mmproj_when_file_exists_and_skips_none_or_missing() {
        let tmp = std::env::temp_dir().join(format!("exovon_mmproj_arg_test_{}.gguf", std::process::id()));
        std::fs::write(&tmp, b"stub").unwrap();

        let mut opts = base_opts();
        opts.mmproj_path = Some(tmp.to_string_lossy().to_string());
        let args = build_llama_server_args(&opts);
        assert!(args.windows(2).any(|w| w == ["--mmproj", &tmp.to_string_lossy()]));

        opts.mmproj_path = Some("none".into());
        let off_args = build_llama_server_args(&opts);
        assert!(!off_args.iter().any(|a| a == "--mmproj"));

        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn caps_llama_server_prompt_cache_ram_by_default() {
        let mut opts = base_opts();
        let default_args = build_llama_server_args(&opts);
        assert!(default_args.windows(2).any(|w| w == ["-cram", "256"]));

        opts.cache_ram_mib = Some(1024);
        let custom_args = build_llama_server_args(&opts);
        assert!(custom_args.windows(2).any(|w| w == ["-cram", "1024"]));
    }

    #[test]
    fn emits_dflash2_and_draft_model_args() {
        let tmp_draft = std::env::temp_dir().join(format!(
            "Qwen4-35B-A3B-DFlash2-Q8_0_{}.gguf",
            std::process::id()
        ));
        std::fs::write(&tmp_draft, b"stub").unwrap();

        let mut opts = base_opts();
        opts.speculative_type = Some("draft-dflash2".into());
        opts.spec_draft_model = Some(tmp_draft.to_string_lossy().to_string());
        opts.spec_draft_n_max = Some(8);
        opts.spec_draft_n_min = Some(1);

        let args = build_llama_server_args(&opts);
        assert!(args.windows(2).any(|w| w == ["--spec-type", "draft-dflash2"]));
        assert!(args
            .windows(2)
            .any(|w| w == ["--spec-draft-model", &tmp_draft.to_string_lossy()]));
        assert!(args.windows(2).any(|w| w == ["-ngld", "999"]));
        assert!(args.windows(2).any(|w| w == ["--spec-draft-n-max", "8"]));

        // Auto-infers draft-dflash2 when draft model contains dflash2 and speculative_type is omitted
        opts.speculative_type = None;
        let inferred_args = build_llama_server_args(&opts);
        assert!(inferred_args
            .windows(2)
            .any(|w| w == ["--spec-type", "draft-dflash2"]));

        let _ = std::fs::remove_file(&tmp_draft);
    }
}
