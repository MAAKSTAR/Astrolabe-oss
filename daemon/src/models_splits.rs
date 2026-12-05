// =============================================================================
// Split GGUF Grouping, Engram (.gguf_file) & Multi-Part HF Download Helpers
// =============================================================================

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::models::{DownloadProgress, DownloadRecord, LocalModel};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GgufSplitInfo {
    pub stem: String,
    pub part: u32,
    pub total: u32,
    pub width: usize,
}

/// Parse filenames like `Qwen4-35B-Q4_K_M-00001-of-00003.gguf`.
pub fn parse_gguf_split_info(filename: &str) -> Option<GgufSplitInfo> {
    let lower = filename.to_ascii_lowercase();
    if !lower.ends_with(".gguf") {
        return None;
    }
    let without_ext = &filename[..filename.len() - 5];
    let of_pos = without_ext.to_ascii_lowercase().rfind("-of-")?;
    let total_str = &without_ext[of_pos + 4..];
    if total_str.is_empty() || !total_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let before_of = &without_ext[..of_pos];
    let dash_pos = before_of.rfind('-')?;
    let part_str = &before_of[dash_pos + 1..];
    if part_str.is_empty() || !part_str.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let part = part_str.parse::<u32>().ok()?;
    let total = total_str.parse::<u32>().ok()?;
    if part == 0 || total < 2 || part > total {
        return None;
    }
    Some(GgufSplitInfo {
        stem: before_of[..dash_pos].to_string(),
        part,
        total,
        width: part_str.len().max(total_str.len()),
    })
}

pub fn format_human_size(bytes: u64) -> String {
    const GB: u64 = 1_073_741_824;
    const MB: u64 = 1_048_576;
    if bytes >= GB {
        format!("{:.1} GB", bytes as f64 / GB as f64)
    } else {
        format!("{:.1} MB", bytes as f64 / MB as f64)
    }
}

/// Group split GGUF shards (`*-00001-of-0000N.gguf` .. `*-0000N-of-0000N.gguf`)
/// by `(parent_dir, stem)` so only the primary shard is listed and `size_bytes`
/// reflects the combined size of all shards on disk.
pub fn group_split_gguf_models(models: Vec<LocalModel>) -> Vec<LocalModel> {
    let mut passthrough = Vec::new();
    let mut groups: HashMap<(PathBuf, String), Vec<(GgufSplitInfo, LocalModel)>> = HashMap::new();

    for m in models {
        if let Some(info) = parse_gguf_split_info(&m.name) {
            let parent = PathBuf::from(&m.path)
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_default();
            groups
                .entry((parent, info.stem.clone()))
                .or_default()
                .push((info, m));
        } else {
            passthrough.push(m);
        }
    }

    for (_, mut shards) in groups {
        shards.sort_by_key(|(info, _)| info.part);
        let total_bytes: u64 = shards.iter().map(|(_, m)| m.size_bytes).sum();
        if let Some((_, mut primary)) = shards.into_iter().next() {
            primary.size_bytes = total_bytes;
            primary.size_display = format_human_size(total_bytes);
            passthrough.push(primary);
        }
    }

    passthrough.sort_by(|a, b| a.name.cmp(&b.name));
    passthrough
}

/// Given a HuggingFace URL and filename for shard 1 (`-00001-of-0000N.gguf`),
/// return `(sibling_url, sibling_filename)` for shards `2..=N`.
pub fn expand_hf_split_siblings(url: &str, filename: &str) -> Vec<(String, String)> {
    let Some(info) = parse_gguf_split_info(filename) else {
        return vec![];
    };
    if info.part != 1 {
        return vec![];
    }
    let old_marker = format!(
        "-{:0w$}-of-{:0w$}.gguf",
        1,
        info.total,
        w = info.width
    );
    let mut out = Vec::new();
    for p in 2..=info.total {
        let new_marker = format!(
            "-{:0w$}-of-{:0w$}.gguf",
            p,
            info.total,
            w = info.width
        );
        let sib_name = if let Some(idx) = filename.to_ascii_lowercase().rfind(&old_marker.to_ascii_lowercase()) {
            format!("{}{}", &filename[..idx], new_marker)
        } else {
            continue;
        };
        let sib_url = if let Some(idx) = url.to_ascii_lowercase().rfind(&old_marker.to_ascii_lowercase()) {
            format!("{}{}", &url[..idx], new_marker)
        } else {
            continue;
        };
        out.push((sib_url, sib_name));
    }
    out
}

/// Derive a missing split-GGUF shard's URL and sibling manifest record from any recorded sibling part.
pub fn resolve_split_sibling_record<'a>(
    manifest: &'a HashMap<String, DownloadRecord>,
    target_filename: &str,
) -> Option<(String, &'a DownloadRecord)> {
    let target = parse_gguf_split_info(target_filename)?;
    let target_marker = format!("-{:0w$}-of-{:0w$}.gguf", target.part, target.total, w = target.width);

    for (key, rec) in manifest {
        let cand_name = Path::new(key)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| rec.filename.clone());
        let Some(sib) = parse_gguf_split_info(&cand_name) else {
            continue;
        };
        if sib.total != target.total || !sib.stem.eq_ignore_ascii_case(&target.stem) {
            continue;
        }
        let sib_marker = format!("-{:0w$}-of-{:0w$}.gguf", sib.part, sib.total, w = sib.width);
        let url_l = rec.url.to_ascii_lowercase();
        let sib_l = sib_marker.to_ascii_lowercase();
        if let Some(idx) = url_l.rfind(&sib_l) {
            let derived_url = format!("{}{}{}", &rec.url[..idx], target_marker, &rec.url[idx + sib_marker.len()..]);
            return Some((derived_url, rec));
        }
    }
    None
}

fn collect_aria2_sidecars(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let fname = path.file_name().unwrap_or_default().to_string_lossy();
        if fname.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect_aria2_sidecars(&path, depth + 1, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("aria2") {
            let Some(model_path_str) = path.to_string_lossy().strip_suffix(".aria2").map(|s| s.to_string()) else {
                continue;
            };
            let model_path = PathBuf::from(model_path_str);
            if model_path.exists() {
                out.push(model_path);
            }
        }
    }
}

/// Scan models_dir for `.aria2` partial downloads (including orphaned split shards) so the UI shows Resume.
pub fn discover_resumable_aria2_downloads(
    models_dir: &str,
    manifest: &HashMap<String, DownloadRecord>,
) -> Vec<DownloadProgress> {
    let root = Path::new(models_dir);
    let mut model_paths = Vec::new();
    collect_aria2_sidecars(root, 0, &mut model_paths);

    let mut out = Vec::new();
    for model_path in model_paths {
        let Some(fname) = model_path.file_name().map(|s| s.to_string_lossy().to_string()) else {
            continue;
        };
        let rel_path = model_path
            .strip_prefix(root)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"));

        let meta = match std::fs::metadata(&model_path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let logical_bytes = meta.len();
        #[cfg(unix)]
        let actual_bytes = {
            use std::os::unix::fs::MetadataExt;
            (meta.blocks() * 512).min(logical_bytes.max(meta.blocks() * 512))
        };
        #[cfg(not(unix))]
        let actual_bytes = 0u64;

        let direct_rec = manifest.get(&fname);
        let sibling_rec = if direct_rec.is_none() {
            resolve_split_sibling_record(manifest, &fname)
        } else {
            None
        };

        let total_bytes = direct_rec
            .map(|r| r.total_bytes)
            .filter(|&t| t > 0)
            .unwrap_or(logical_bytes);
        let url = direct_rec
            .map(|r| r.url.clone())
            .or_else(|| sibling_rec.as_ref().map(|(u, _)| u.clone()));
        let modality = direct_rec
            .and_then(|r| r.modality.clone())
            .or_else(|| sibling_rec.as_ref().and_then(|(_, r)| r.modality.clone()));

        let pct = if total_bytes > 0 {
            ((actual_bytes as f64 / total_bytes as f64) * 100.0).min(99.0)
        } else {
            0.0
        };

        out.push(DownloadProgress {
            model_name: fname,
            downloaded_bytes: actual_bytes,
            total_bytes,
            percent: pct,
            speed_bytes_per_sec: None,
            speed_display: None,
            eta_seconds: None,
            status: "paused".to_string(),
            url,
            relative_path: rel_path,
            modality,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ModelFamily;

    fn dummy_model(name: &str, path: &str, size_bytes: u64) -> LocalModel {
        LocalModel {
            name: name.into(),
            path: path.into(),
            relative_path: Some(format!("llm/{}", name)),
            modality: Some("llm".into()),
            component_role: None,
            size_bytes,
            size_display: format_human_size(size_bytes),
            max_context_length: Some(32768),
            total_layers: Some(32),
            architecture: "qwen4".into(),
            quantization: "Q4_K_M".into(),
            format: Some("gguf".into()),
            model_family: ModelFamily::TextLlm,
            reasoning_capabilities: None,
        }
    }

    #[test]
    fn groups_split_gguf_shards_and_sums_sizes() {
        let models = vec![
            dummy_model("Qwen4-Q4_K_M-00002-of-00002.gguf", "/m/llm/Qwen4-Q4_K_M-00002-of-00002.gguf", 4_000_000_000),
            dummy_model("Qwen4-Q4_K_M-00001-of-00002.gguf", "/m/llm/Qwen4-Q4_K_M-00001-of-00002.gguf", 6_000_000_000),
            dummy_model("Single.gguf", "/m/llm/Single.gguf", 1_000_000),
        ];
        let grouped = group_split_gguf_models(models);
        assert_eq!(grouped.len(), 2);
        let qwen = grouped.iter().find(|m| m.name.contains("Qwen4")).unwrap();
        assert_eq!(qwen.name, "Qwen4-Q4_K_M-00001-of-00002.gguf");
        assert_eq!(qwen.size_bytes, 10_000_000_000);
    }

    #[test]
    fn expands_hf_split_siblings_for_part_one() {
        let url = "https://huggingface.co/org/repo/resolve/main/Model-Q4_K_M-00001-of-00003.gguf";
        let fname = "Model-Q4_K_M-00001-of-00003.gguf";
        let siblings = expand_hf_split_siblings(url, fname);
        assert_eq!(siblings.len(), 2);
        assert_eq!(siblings[0].1, "Model-Q4_K_M-00002-of-00003.gguf");
        assert_eq!(
            siblings[1].0,
            "https://huggingface.co/org/repo/resolve/main/Model-Q4_K_M-00003-of-00003.gguf"
        );
        assert!(expand_hf_split_siblings(url, "Model-Q4_K_M-00002-of-00003.gguf").is_empty());
    }

    #[test]
    fn classifies_gguf_file_as_ple_component() {
        let meta = crate::models::GgufMeta::default();
        let (modality, role, family) =
            crate::models::classify_model_entry("engram/qwen4_engram.gguf_file", &meta, None);
        assert_eq!(modality, "component");
        assert_eq!(role.as_deref(), Some("ple"));
        assert_eq!(family, ModelFamily::PipelineComponent);
        assert_eq!(crate::models::normalize_component_role("engram"), Some("ple"));
    }

    #[test]
    fn derives_missing_split_shard_url_from_sibling_record() {
        let mut manifest = HashMap::new();
        manifest.insert(
            "Qwen4-35B-00002-of-00002.gguf".to_string(),
            DownloadRecord {
                filename: "Qwen4-35B-00002-of-00002.gguf".to_string(),
                url: "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ3_XXS/Qwen4-35B-00002-of-00002.gguf".to_string(),
                total_bytes: 11_000_000_000,
                status: "finished".to_string(),
                modality: Some("llm".to_string()),
                family: Some("text_llm".to_string()),
                relative_path: Some("llm/Qwen4-35B-00002-of-00002.gguf".to_string()),
                repo_id: Some("unsloth/Qwen4-35B-A3B-GGUF".to_string()),
            },
        );
        let (derived_url, rec) =
            resolve_split_sibling_record(&manifest, "Qwen4-35B-00001-of-00002.gguf").unwrap();
        assert_eq!(
            derived_url,
            "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ3_XXS/Qwen4-35B-00001-of-00002.gguf"
        );
        assert_eq!(rec.repo_id.as_deref(), Some("unsloth/Qwen4-35B-A3B-GGUF"));
    }
}
