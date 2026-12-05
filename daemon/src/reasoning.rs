use serde::{Deserialize, Serialize};

const CANONICAL_EFFORTS: &[&str] = &["minimal", "low", "medium", "high", "xhigh", "max"];

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq, Default)]
pub struct ReasoningCapabilities {
    pub supported: bool,
    pub can_toggle: bool,
    pub default_enabled: bool,
    pub modes: Vec<String>,
    pub efforts: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disable_via_effort: Option<String>,
    pub source: String,
}

fn contains_ci(haystack: &str, needle: &str) -> bool {
    haystack.to_ascii_lowercase().contains(&needle.to_ascii_lowercase())
}

fn extract_quoted_tokens(segment: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = segment.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let q = bytes[i];
        if q == b'\'' || q == b'"' {
            let start = i + 1;
            let mut end = start;
            while end < bytes.len() && bytes[end] != q {
                if bytes[end] == b'\\' && end + 1 < bytes.len() {
                    end += 2;
                } else {
                    end += 1;
                }
            }
            if end < bytes.len() {
                let tok = segment[start..end].trim().to_ascii_lowercase();
                if !tok.is_empty() && !out.contains(&tok) {
                    out.push(tok);
                }
                i = end + 1;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn extract_efforts_from_template(template: &str) -> (Vec<String>, Option<String>, Option<String>) {
    let lower = template.to_ascii_lowercase();
    let has_effort_var = lower.contains("reasoning_effort")
        || lower.contains("thinking_effort")
        || lower.contains("effort_map");
    if !has_effort_var {
        return (Vec::new(), None, None);
    }

    let mut raw_tokens: Vec<String> = Vec::new();
    let mut default_effort: Option<String> = None;

    // 1. Inspect tuple/list membership guards, e.g. `reasoning_effort not in ('xhigh', 'high', 'low', 'off')`
    for marker in ["reasoning_effort", "thinking_effort", "resolved_reasoning_effort"] {
        let mut search_from = 0;
        while let Some(rel) = lower[search_from..].find(marker) {
            let pos = search_from + rel;
            let window_end = (pos + 240).min(template.len());
            let slice = &lower[pos..window_end];

            // Detect `|default('high')` / `| default("xhigh")`
            if default_effort.is_none() {
                if let Some(def_pos) = slice.find("default(") {
                    let after = &slice[def_pos + 8..slice.len().min(def_pos + 40)];
                    if let Some(close) = after.find(')') {
                        for tok in extract_quoted_tokens(&after[..close]) {
                            if CANONICAL_EFFORTS.contains(&tok.as_str()) {
                                default_effort = Some(tok);
                                break;
                            }
                        }
                    }
                }
            }

            if let Some(in_rel) = slice.find(" in ") {
                let after_in = &slice[in_rel + 4..];
                let open_delim = after_in.find('(').or_else(|| after_in.find('['));
                if let Some(open_idx) = open_delim {
                    if open_idx <= 12 {
                        let open_char = after_in.as_bytes()[open_idx];
                        let close_char = if open_char == b'(' { ')' } else { ']' };
                        if let Some(close_idx) = after_in[open_idx..].find(close_char) {
                            let inside = &after_in[open_idx + 1..open_idx + close_idx];
                            for tok in extract_quoted_tokens(inside) {
                                if !raw_tokens.contains(&tok) {
                                    raw_tokens.push(tok);
                                }
                            }
                        }
                    }
                }
            }

            // Also inspect equality comparisons: `== 'low'`, `!= "medium"`
            for op in ["==", "!="] {
                let mut op_from = 0;
                while let Some(op_rel) = slice[op_from..].find(op) {
                    let op_pos = op_from + op_rel + op.len();
                    let rhs = &slice[op_pos..slice.len().min(op_pos + 24)];
                    for tok in extract_quoted_tokens(rhs) {
                        if (CANONICAL_EFFORTS.contains(&tok.as_str()) || tok == "none" || tok == "off")
                            && !raw_tokens.contains(&tok)
                        {
                            raw_tokens.push(tok);
                        }
                    }
                    op_from = op_pos;
                }
            }

            search_from = pos + marker.len();
        }
    }

    // 2. Inspect effort lookup maps, e.g. `effort_map = {"none": 0.0, "minimal": 0.1, ...}`
    if let Some(map_pos) = lower.find("effort_map") {
        if let Some(brace_open) = lower[map_pos..lower.len().min(map_pos + 80)].find('{') {
            let start = map_pos + brace_open + 1;
            if let Some(brace_close) = lower[start..lower.len().min(start + 400)].find('}') {
                let body = &lower[start..start + brace_close];
                for pair in body.split(',') {
                    if let Some((lhs, _)) = pair.split_once(':') {
                        for tok in extract_quoted_tokens(lhs) {
                            if !raw_tokens.contains(&tok) {
                                raw_tokens.push(tok);
                            }
                        }
                    }
                }
            }
        }
    }

    // 3. Fallback equality check on resolved effort variables like `eff == 'high'`
    if raw_tokens.is_empty() {
        for cand in CANONICAL_EFFORTS {
            let sq = format!("== '{}'", cand);
            let dq = format!("== \"{}\"", cand);
            if lower.contains(&sq) || lower.contains(&dq) {
                raw_tokens.push((*cand).to_string());
            }
        }
    }

    let disable_via_effort = if raw_tokens.iter().any(|t| t == "none") {
        Some("none".to_string())
    } else if raw_tokens.iter().any(|t| t == "off") {
        Some("off".to_string())
    } else {
        None
    };

    let mut efforts: Vec<String> = Vec::new();
    for canonical in CANONICAL_EFFORTS {
        if raw_tokens.iter().any(|t| t == canonical) {
            efforts.push((*canonical).to_string());
        }
    }
    if !efforts.is_empty() {
        efforts.insert(0, "auto".to_string());
    }

    (efforts, default_effort, disable_via_effort)
}

/// Inspect embedded Jinja chat_template + architecture to determine honest model thinking & effort support.
pub fn detect_gguf_reasoning_capabilities(
    chat_template: Option<&str>,
    arch: &str,
    name: &str,
) -> ReasoningCapabilities {
    let arch_l = arch.to_ascii_lowercase();
    let name_l = name.to_ascii_lowercase();

    // Non-chat / FIM / embedding models never support thinking controls
    if arch_l == "refact" || name_l.contains("-fim") || name_l.contains("embed") {
        return ReasoningCapabilities {
            supported: false,
            source: "architecture".to_string(),
            ..Default::default()
        };
    }

    if let Some(tpl) = chat_template.filter(|s| !s.trim().is_empty()) {
        let lower = tpl.to_ascii_lowercase();
        let has_enable_thinking = lower.contains("enable_thinking");
        let (efforts, default_effort, disable_via_effort) = extract_efforts_from_template(tpl);
        let has_think_tags = lower.contains("<think>")
            || lower.contains("</think>")
            || lower.contains("<|think|>")
            || lower.contains("<|content_thinking|>")
            || lower.contains("<|channel>thought");
        let has_reasoning_fields = lower.contains("reasoning_content")
            || lower.contains("message.thinking")
            || lower.contains("render_reasoning")
            || lower.contains("thinking_effort")
            || lower.contains("reasoning_effort");

        let supported = has_enable_thinking || !efforts.is_empty() || has_think_tags || has_reasoning_fields;
        if !supported {
            return ReasoningCapabilities {
                supported: false,
                source: "chat_template".to_string(),
                ..Default::default()
            };
        }

        let can_toggle = has_enable_thinking || disable_via_effort.is_some();
        let default_enabled = if has_enable_thinking {
            contains_ci(tpl, "enable_thinking | default(true)")
                || contains_ci(tpl, "enable_thinking|default(true)")
                || contains_ci(tpl, "enable_thinking is undefined or enable_thinking is true")
                || contains_ci(tpl, "enable_thinking | default(none)")
        } else {
            true
        };

        let modes = if can_toggle {
            vec!["auto".to_string(), "on".to_string(), "off".to_string()]
        } else {
            vec!["on".to_string()]
        };

        return ReasoningCapabilities {
            supported: true,
            can_toggle,
            default_enabled,
            modes,
            efforts,
            default_effort,
            disable_via_effort,
            source: "chat_template".to_string(),
        };
    }

    // Fallback when GGUF omits tokenizer.chat_template
    let always_on_arch = name_l.contains("deepseek-r1") || name_l.contains("qwq") || name_l.contains("-r1-");
    let toggle_arch = arch_l == "qwen35"
        || arch_l == "qwen4exp"
        || arch_l.starts_with("spark")
        || name_l.contains("qwen3")
        || name_l.contains("qwen4")
        || name_l.contains("spark")
        || name_l.contains("magistral")
        || name_l.contains("cogito")
        || name_l.contains("gpt-oss");

    if always_on_arch {
        return ReasoningCapabilities {
            supported: true,
            can_toggle: false,
            default_enabled: true,
            modes: vec!["on".to_string()],
            efforts: Vec::new(),
            default_effort: None,
            disable_via_effort: None,
            source: "architecture".to_string(),
        };
    }
    if toggle_arch {
        let gpt_oss_efforts = if name_l.contains("gpt-oss") || arch_l.contains("gptoss") {
            vec!["auto".into(), "low".into(), "medium".into(), "high".into()]
        } else {
            Vec::new()
        };
        return ReasoningCapabilities {
            supported: true,
            can_toggle: !name_l.contains("gpt-oss"),
            default_enabled: true,
            modes: if name_l.contains("gpt-oss") {
                vec!["on".into()]
            } else {
                vec!["auto".into(), "on".into(), "off".into()]
            },
            efforts: gpt_oss_efforts,
            default_effort: None,
            disable_via_effort: None,
            source: "architecture".to_string(),
        };
    }

    ReasoningCapabilities {
        supported: false,
        source: "architecture".to_string(),
        ..Default::default()
    }
}

/// Sanitize a load request's reasoning mode/effort so unsupported values never trigger template errors.
pub fn clamp_load_reasoning_args(
    caps: Option<&ReasoningCapabilities>,
    mode: Option<String>,
    effort: Option<String>,
) -> (Option<String>, Option<String>) {
    let Some(c) = caps else {
        return (mode, effort);
    };
    if !c.supported {
        return (None, None);
    }
    let clean_mode = mode.and_then(|m| {
        let ml = m.trim().to_ascii_lowercase();
        if ml == "off" && !c.can_toggle {
            Some("auto".to_string())
        } else if c.modes.iter().any(|allowed| allowed == &ml) || ml == "auto" {
            Some(ml)
        } else {
            None
        }
    });
    let clean_effort = if c.efforts.is_empty() {
        None
    } else {
        effort.and_then(|e| {
            let el = e.trim().to_ascii_lowercase();
            if el == "auto" {
                Some("auto".to_string())
            } else if c.efforts.iter().any(|allowed| allowed == &el) {
                Some(el)
            } else {
                c.default_effort.clone()
            }
        })
    };
    (clean_mode, clean_effort)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_spark_restricted_efforts_and_toggle() {
        let tpl = r#"{%- set enable_thinking = enable_thinking | default(true) %}{%- if enable_thinking is true %}{%- set resolved_reasoning_effort = reasoning_effort|default('high') %}{%- if resolved_reasoning_effort not in ('high', 'low') %}{{- raise_exception('bad') }}{%- endif %}{%- endif %}<think>"#;
        let caps = detect_gguf_reasoning_capabilities(Some(tpl), "spark2_5", "Spark-X2.6-4B-Q5_K_S.gguf");
        assert!(caps.supported);
        assert!(caps.can_toggle);
        assert!(caps.default_enabled);
        assert_eq!(caps.modes, vec!["auto", "on", "off"]);
        assert_eq!(caps.efforts, vec!["auto", "low", "high"]);
        assert_eq!(caps.default_effort.as_deref(), Some("high"));
    }

    #[test]
    fn detects_bonsai_xhigh_effort_set() {
        let tpl = r#"{%- if enable_thinking is undefined or enable_thinking is true %}{%- set resolved_reasoning_effort = reasoning_effort|default('xhigh') %}{%- if resolved_reasoning_effort not in ('xhigh', 'medium', 'low') %}{{- raise_exception('bad') }}{%- endif %}{%- endif %}<think>"#;
        let caps = detect_gguf_reasoning_capabilities(Some(tpl), "qwen35", "Ternary-Bonsai-2.5-27B-PTQ1_0.gguf");
        assert!(caps.supported);
        assert!(caps.can_toggle);
        assert_eq!(caps.efforts, vec!["auto", "low", "medium", "xhigh"]);
        assert_eq!(caps.default_effort.as_deref(), Some("xhigh"));
    }

    #[test]
    fn detects_qwen4_efforts_and_off_sentinel() {
        let tpl = r#"{%- set enable_thinking = enable_thinking | default(none) -%}{%- set reasoning_effort = reasoning_effort | default(none) -%}{%- if reasoning_effort is not none and reasoning_effort not in ('xhigh', 'high', 'low', 'off') -%}{{- raise_exception('bad') -}}{%- endif %}<think>"#;
        let caps = detect_gguf_reasoning_capabilities(Some(tpl), "qwen4exp", "Qwen4-35B-A3B.gguf");
        assert!(caps.supported);
        assert!(caps.can_toggle);
        assert_eq!(caps.efforts, vec!["auto", "low", "high", "xhigh"]);
        assert_eq!(caps.disable_via_effort.as_deref(), Some("off"));
    }

    #[test]
    fn detects_inkling_effort_map_with_none() {
        let tpl = r#"{%- set effort_map = {"none": 0.0, "minimal": 0.1, "low": 0.2, "medium": 0.7, "high": 0.9, "xhigh": 0.99, "max": 0.99} -%}{%- set eff = reasoning_effort if reasoning_effort is defined else 0.9 -%}<|content_thinking|>"#;
        let caps = detect_gguf_reasoning_capabilities(Some(tpl), "inkling2_loop", "Inkling-2-Mini.gguf");
        assert!(caps.supported);
        assert!(caps.can_toggle);
        assert_eq!(caps.disable_via_effort.as_deref(), Some("none"));
        assert_eq!(caps.efforts, vec!["auto", "minimal", "low", "medium", "high", "xhigh", "max"]);
    }

    #[test]
    fn detects_qwen35_and_gemma4_as_toggle_without_effort() {
        let tpl = r#"{%- if enable_thinking is defined and enable_thinking is true %}{{- '<think>\n' }}{%- else %}{{- '<think>\n\n</think>\n\n' }}{%- endif %}"#;
        let caps = detect_gguf_reasoning_capabilities(Some(tpl), "qwen35", "Qwen3.5-4B-Q5_K_S.gguf");
        assert!(caps.supported);
        assert!(caps.can_toggle);
        assert_eq!(caps.modes, vec!["auto", "on", "off"]);
        assert!(caps.efforts.is_empty());
    }

    #[test]
    fn detects_lfm25_always_on_thinking() {
        let tpl = r#"{%- set thinking = message.thinking or message.reasoning_content -%}{{- "<|im_start|>assistant\n<think>" -}}"#;
        let caps = detect_gguf_reasoning_capabilities(Some(tpl), "lfm2moe", "LFM2.5-24B-A2B-QAD-Q4_0.gguf");
        assert!(caps.supported);
        assert!(!caps.can_toggle);
        assert_eq!(caps.modes, vec!["on"]);
        assert!(caps.efforts.is_empty());
    }

    #[test]
    fn rejects_instruct_qwen3vl_without_thinking_template() {
        let tpl = r#"{%- for message in messages %}{{- '<|im_start|>' + message.role + '\n' + message.content + '<|im_end|>\n' }}{%- endfor %}<|im_start|>assistant\n"#;
        let caps = detect_gguf_reasoning_capabilities(Some(tpl), "qwen3vl", "Qwen-Image-2.1-Turbo.gguf");
        assert!(!caps.supported);
        assert!(!caps.can_toggle);
        assert!(caps.modes.is_empty());
        assert!(caps.efforts.is_empty());
    }
}
