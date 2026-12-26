// =============================================================================
// Companion Multimodal Vision Projector (mmproj) Auto-Discovery & Resolution
// =============================================================================

use std::path::{Path, PathBuf};

use crate::api::resolve_model_path_in_workspace;
use crate::models::{load_manifest, DownloadRecord};

const GENERIC_TOKENS: &[&str] = &[
    "gguf", "mmproj", "bf16", "f16", "f32", "fp16", "fp32", "q8", "q6", "q5", "q4", "q3", "q2",
    "ud", "iq3", "iq4", "iq2", "xxs", "xs", "k", "m", "s", "l", "it", "instruct", "chat", "qat",
    "of", "00001", "00002", "00003", "00004", "mtp", "engram",
];

fn is_mmproj_filename(name_lower: &str) -> bool {
    name_lower.contains("mmproj") && name_lower.ends_with(".gguf")
}

fn tokenize_model_stem(stem: &str) -> Vec<String> {
    stem.to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|tok| !tok.is_empty() && !GENERIC_TOKENS.contains(tok))
        .map(String::from)
        .collect()
}

fn score_mmproj_candidate(model_tokens: &[String], candidate_stem: &str) -> usize {
    if model_tokens.is_empty() {
        return 0;
    }
    let cand_tokens = tokenize_model_stem(candidate_stem);
    if cand_tokens.is_empty() {
        return 0;
    }
    // Never cross-match distinct major families (e.g. gemma vs qwen).
    for cand_tok in &cand_tokens {
        let is_family_tok = cand_tok.starts_with("qwen")
            || cand_tok.starts_with("gemma")
            || cand_tok.starts_with("llama")
            || cand_tok.starts_with("minicpm")
            || cand_tok.starts_with("inkling");
        if is_family_tok && !model_tokens.iter().any(|m| m == cand_tok) {
            return 0;
        }
    }
    let matches = cand_tokens
        .iter()
        .filter(|ct| model_tokens.iter().any(|mt| mt == *ct))
        .count();
    let required = if model_tokens.len() >= 2 { 2 } else { 1 };
    if matches >= required {
        matches
    } else {
        0
    }
}

fn pick_preferred_precision<'a>(candidates: &'a [PathBuf]) -> Option<&'a PathBuf> {
    candidates.iter().max_by_key(|p| {
        let lower = p
            .file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let prec_score = if lower.contains("bf16") {
            40
        } else if lower.contains("f16") {
            30
        } else if lower.contains("q8") {
            20
        } else if lower.contains("f32") {
            10
        } else {
            5
        };
        prec_score
    })
}

fn scan_dir_mmproj(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            let fname = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if is_mmproj_filename(&fname) {
                out.push(path);
            }
        }
    }
    out
}

fn resolve_record_path(models_dir: &str, rec: &DownloadRecord) -> Option<PathBuf> {
    if let Some(ref rel) = rec.relative_path {
        let p = Path::new(models_dir).join(rel);
        if p.is_file() {
            return Some(p);
        }
    }
    let resolved = resolve_model_path_in_workspace(
        models_dir,
        &rec.filename,
        &["components/mmproj", "mmproj", "llm"],
    );
    if resolved.is_file() {
        Some(resolved)
    } else {
        None
    }
}

/// Resolves an explicit or companion `mmproj` file path for a `llama-server` model load.
///
/// Resolution order:
/// 1. Explicit non-empty `requested` path (returns `None` if explicitly `"none"`/`"off"`).
/// 2. Sibling `mmproj*.gguf` in the same folder as `model_path`.
/// 3. Companion `mmproj*.gguf` in `.downloads_manifest.json` sharing the same `repo_id`.
/// 4. Token-matched `mmproj*.gguf` inside `components/mmproj/` or `llm/`.
pub fn resolve_mmproj_path(
    models_dir: &str,
    model_path: &Path,
    requested: Option<&str>,
) -> Option<String> {
    if let Some(raw) = requested {
        let trimmed = raw.trim();
        if trimmed.eq_ignore_ascii_case("none")
            || trimmed.eq_ignore_ascii_case("off")
            || trimmed.eq_ignore_ascii_case("disabled")
        {
            return None;
        }
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("auto") {
            let resolved = resolve_model_path_in_workspace(
                models_dir,
                trimmed,
                &["components/mmproj", "mmproj", "llm"],
            );
            if resolved.is_file() {
                return Some(resolved.to_string_lossy().to_string());
            }
            tracing::warn!(
                "Requested mmproj '{}' could not be resolved on disk; falling back to auto-discovery",
                trimmed
            );
        }
    }

    // 1. Sibling mmproj inside the model's own directory (e.g. lmstudio-community/gemma-4-.../).
    if let Some(parent) = model_path.parent() {
        let siblings = scan_dir_mmproj(parent);
        if let Some(best) = pick_preferred_precision(&siblings) {
            return Some(best.to_string_lossy().to_string());
        }
    }

    // 2. Match via `.downloads_manifest.json` repo_id (handles generic names like `mmproj-BF16.gguf`).
    let model_fname = model_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let manifest = load_manifest(models_dir);
    let model_repo = manifest
        .get(&model_fname)
        .and_then(|r| r.repo_id.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    if let Some(ref repo_lc) = model_repo {
        let repo_matches: Vec<PathBuf> = manifest
            .values()
            .filter(|rec| {
                let is_proj = is_mmproj_filename(&rec.filename.to_ascii_lowercase());
                let same_repo = rec
                    .repo_id
                    .as_deref()
                    .map(|r| r.trim().to_ascii_lowercase() == *repo_lc)
                    .unwrap_or(false);
                is_proj && same_repo && rec.status != "downloading" && rec.status != "paused"
            })
            .filter_map(|rec| resolve_record_path(models_dir, rec))
            .collect();
        if let Some(best) = pick_preferred_precision(&repo_matches) {
            return Some(best.to_string_lossy().to_string());
        }
    }

    // 3. Token-matched mmproj inside components/mmproj/ and llm/.
    let model_tokens = tokenize_model_stem(
        model_path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .as_deref()
            .unwrap_or(&model_fname),
    );
    let mut best_scored: Vec<(usize, PathBuf)> = Vec::new();
    for dir in [
        Path::new(models_dir).join("components").join("mmproj"),
        Path::new(models_dir).join("mmproj"),
        Path::new(models_dir).join("llm"),
    ] {
        for cand in scan_dir_mmproj(&dir) {
            let cand_stem = cand
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let score = score_mmproj_candidate(&model_tokens, &cand_stem);
            if score > 0 {
                best_scored.push((score, cand));
            }
        }
    }
    if !best_scored.is_empty() {
        let max_score = best_scored.iter().map(|(s, _)| *s).max().unwrap_or(0);
        let top_cands: Vec<PathBuf> = best_scored
            .into_iter()
            .filter(|(s, _)| *s == max_score)
            .map(|(_, p)| p)
            .collect();
        if let Some(best) = pick_preferred_precision(&top_cands) {
            return Some(best.to_string_lossy().to_string());
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::update_manifest_entry_with_meta;

    #[test]
    fn resolves_sibling_mmproj_and_respects_none_override() {
        let tmp = std::env::temp_dir().join(format!("exovon_mmproj_sib_{}", std::process::id()));
        let model_dir = tmp.join("gemma");
        std::fs::create_dir_all(&model_dir).unwrap();
        let model_file = model_dir.join("gemma-4-26B-Q4_0.gguf");
        let mm_file = model_dir.join("mmproj-gemma-4-26B-BF16.gguf");
        std::fs::write(&model_file, b"m").unwrap();
        std::fs::write(&mm_file, b"mm").unwrap();

        let auto = resolve_mmproj_path(&tmp.to_string_lossy(), &model_file, None);
        assert_eq!(auto.as_deref(), Some(mm_file.to_string_lossy().as_ref()));

        let disabled = resolve_mmproj_path(&tmp.to_string_lossy(), &model_file, Some("none"));
        assert!(disabled.is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn resolves_manifest_repo_matched_mmproj_without_family_collision() {
        let tmp = std::env::temp_dir().join(format!("exovon_mmproj_repo_{}", std::process::id()));
        let llm_dir = tmp.join("llm");
        let mm_dir = tmp.join("components").join("mmproj");
        std::fs::create_dir_all(&llm_dir).unwrap();
        std::fs::create_dir_all(&mm_dir).unwrap();

        let qwen_model = llm_dir.join("Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002.gguf");
        let qwen_mm = mm_dir.join("mmproj-Qwen4-35B-A3B-BF16.gguf");
        let gemma_mm = mm_dir.join("mmproj-gemma-4-26B-BF16.gguf");
        std::fs::write(&qwen_model, b"q").unwrap();
        std::fs::write(&qwen_mm, b"qmm").unwrap();
        std::fs::write(&gemma_mm, b"gmm").unwrap();

        let ws = tmp.to_string_lossy().to_string();
        update_manifest_entry_with_meta(
            &ws,
            "Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002.gguf",
            "https://hf.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/q.gguf",
            100,
            "finished",
            Some("llm/Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002.gguf"),
            Some("llm"),
            Some("text_llm"),
            Some("unsloth/Qwen4-35B-A3B-GGUF"),
        );
        update_manifest_entry_with_meta(
            &ws,
            "mmproj-Qwen4-35B-A3B-BF16.gguf",
            "https://hf.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/mmproj-BF16.gguf",
            50,
            "finished",
            Some("components/mmproj/mmproj-Qwen4-35B-A3B-BF16.gguf"),
            Some("component"),
            Some("pipeline_component"),
            Some("unsloth/Qwen4-35B-A3B-GGUF"),
        );

        let resolved = resolve_mmproj_path(&ws, &qwen_model, None);
        assert_eq!(resolved.as_deref(), Some(qwen_mm.to_string_lossy().as_ref()));

        // Unrelated model in llm/ should NOT pick Qwen4 or Gemma mmproj by accident.
        let bonsai = llm_dir.join("Ternary-Bonsai-2.5-27B.gguf");
        std::fs::write(&bonsai, b"b").unwrap();
        assert!(resolve_mmproj_path(&ws, &bonsai, None).is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
