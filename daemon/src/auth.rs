// =============================================================================
// Astrolabe Secure API Key Store & Bearer Token Authentication
// =============================================================================

use ring::digest::{digest, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn hash_token(token: &str) -> String {
    let digest_val = digest(&SHA256, token.trim().as_bytes());
    hex_encode(digest_val.as_ref())
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiKeyRecord {
    pub id: String,
    pub label: String,
    pub prefix: String,
    pub key_hash: String,
    pub created_at: u64,
    pub last_used_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiKeyPublicDto {
    pub id: String,
    pub label: String,
    pub prefix: String,
    pub created_at: u64,
    pub last_used_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateKeyResponse {
    pub id: String,
    pub label: String,
    pub prefix: String,
    pub key: String, // Full key shown ONLY once upon generation
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiKeyStore {
    pub auth_required: bool,
    pub keys: Vec<ApiKeyRecord>,
}

impl Default for ApiKeyStore {
    fn default() -> Self {
        Self {
            auth_required: false,
            keys: Vec::new(),
        }
    }
}

impl ApiKeyStore {
    fn get_store_path() -> PathBuf {
        let home = std::env::var("HOME")
            .ok()
            .or_else(|| std::env::var("USERPROFILE").ok())
            .unwrap_or_else(|| ".".to_string());
        let dir = Path::new(&home).join(".exovon");
        let _ = std::fs::create_dir_all(&dir);
        dir.join("api_keys.json")
    }

    pub fn load() -> Self {
        let path = Self::get_store_path();
        if path.exists() {
            if let Ok(content) = std::fs::read_to_string(&path) {
                if let Ok(store) = serde_json::from_str::<Self>(&content) {
                    tracing::info!("🔑 Loaded {} Astrolabe API key(s) from {}", store.keys.len(), path.display());
                    return store;
                }
            }
        }
        let store = Self::default();
        store.save();
        store
    }

    pub fn save(&self) {
        let path = Self::get_store_path();
        if let Ok(json) = serde_json::to_string_pretty(self) {
            if let Ok(mut file) = File::create(&path) {
                let _ = file.write_all(json.as_bytes());
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
                }
            }
        }
    }

    pub fn generate_key(&mut self, label: &str) -> Result<CreateKeyResponse, String> {
        let rng = SystemRandom::new();
        let mut raw_bytes = [0u8; 32];
        rng.fill(&mut raw_bytes)
            .map_err(|_| "Failed to generate secure random entropy for API key".to_string())?;

        let hex_secret = hex_encode(&raw_bytes);
        let full_key = format!("sk-astro-{}", hex_secret);
        let key_hash = hash_token(&full_key);

        let mut id_bytes = [0u8; 6];
        let _ = rng.fill(&mut id_bytes);
        let id = format!("key_{}", hex_encode(&id_bytes));
        let prefix = format!("{}...", &full_key[..15]);
        let created_at = now_secs();

        let record = ApiKeyRecord {
            id: id.clone(),
            label: if label.trim().is_empty() { "External Client".to_string() } else { label.trim().to_string() },
            prefix: prefix.clone(),
            key_hash,
            created_at,
            last_used_at: None,
        };

        self.keys.push(record);
        self.save();

        Ok(CreateKeyResponse {
            id,
            label: if label.trim().is_empty() { "External Client".to_string() } else { label.trim().to_string() },
            prefix,
            key: full_key,
            created_at,
        })
    }

    pub fn revoke_key(&mut self, id: &str) -> bool {
        let before = self.keys.len();
        self.keys.retain(|k| k.id != id);
        let removed = self.keys.len() < before;
        if removed {
            self.save();
        }
        removed
    }

    pub fn set_auth_required(&mut self, required: bool) {
        self.auth_required = required;
        self.save();
    }

    pub fn validate_token(&mut self, token: &str) -> bool {
        let token_trimmed = token.trim();
        if token_trimmed.is_empty() {
            return false;
        }

        // Strip optional Bearer prefix if caller passed the full header string
        let bare_token = if let Some(stripped) = token_trimmed.strip_prefix("Bearer ") {
            stripped.trim()
        } else if let Some(stripped) = token_trimmed.strip_prefix("bearer ") {
            stripped.trim()
        } else {
            token_trimmed
        };

        let incoming_hash = hash_token(bare_token);
        let incoming_bytes = incoming_hash.as_bytes();

        let mut matched_index = None;
        for (i, k) in self.keys.iter().enumerate() {
            let stored_bytes = k.key_hash.as_bytes();
            if stored_bytes.len() == incoming_bytes.len() {
                if stored_bytes.ct_eq(incoming_bytes).into() {
                    matched_index = Some(i);
                    break;
                }
            }
        }

        if let Some(idx) = matched_index {
            self.keys[idx].last_used_at = Some(now_secs());
            self.save();
            true
        } else {
            false
        }
    }

    pub fn list_public_keys(&self) -> Vec<ApiKeyPublicDto> {
        self.keys
            .iter()
            .map(|k| ApiKeyPublicDto {
                id: k.id.clone(),
                label: k.label.clone(),
                prefix: k.prefix.clone(),
                created_at: k.created_at,
                last_used_at: k.last_used_at,
            })
            .collect()
    }
}
