// =============================================================================
// Resilient GitHub Release & Archive Downloader (reqwest + curl fallback)
// =============================================================================

use std::error::Error;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use futures::StreamExt;
use tokio::io::AsyncWriteExt;

use crate::llama_updater_match::GhRelease;

/// Format a `std::error::Error` and its full `.source()` chain into a concise diagnostic string.
pub fn format_error_chain(err: &dyn Error) -> String {
    let mut parts = vec![err.to_string()];
    let mut current = err.source();
    while let Some(src) = current {
        let msg = src.to_string();
        if !parts.iter().any(|p| p == &msg) {
            parts.push(msg);
        }
        current = src.source();
    }
    parts.join(": ")
}

/// Fetch GitHub releases JSON with `per_page` limit, `connect_timeout(15s)`,
/// `timeout(45s)`, 1 retry, and `curl -fsSL` fallback.
pub async fn fetch_github_releases_resilient(
    repo: &str,
    per_page: u8,
) -> Result<Vec<GhRelease>, (bool, String)> {
    let url = format!(
        "https://api.github.com/repos/{}/releases?per_page={}",
        repo, per_page
    );

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| (false, format!("Failed to construct HTTP client: {}", format_error_chain(&e))))?;

    let mut last_err = String::new();
    for attempt in 1..=2 {
        match client
            .get(&url)
            .header("User-Agent", "Astrolabe-IDE")
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            Ok(res) => {
                let status = res.status();
                if status == reqwest::StatusCode::FORBIDDEN
                    || status == reqwest::StatusCode::TOO_MANY_REQUESTS
                {
                    return Err((
                        true,
                        format!(
                            "GitHub API rate limit exceeded (HTTP {}). Try again later.",
                            status.as_u16()
                        ),
                    ));
                }
                if !status.is_success() {
                    last_err = format!("GitHub API for {} returned HTTP {}", repo, status.as_u16());
                    if status.is_server_error() && attempt == 1 {
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        continue;
                    }
                    return Err((false, last_err));
                }
                match res.json::<Vec<GhRelease>>().await {
                    Ok(releases) => return Ok(releases),
                    Err(e) => {
                        last_err = format!(
                            "Failed to parse GitHub releases JSON for {}: {}",
                            repo,
                            format_error_chain(&e)
                        );
                    }
                }
            }
            Err(e) => {
                last_err = format!(
                    "Failed to reach GitHub API for {}: {}",
                    repo,
                    format_error_chain(&e)
                );
            }
        }
        if attempt == 1 {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    tracing::warn!("reqwest GitHub release fetch failed ({}); trying curl fallback", last_err);
    match fetch_github_releases_via_curl(&url).await {
        Ok(releases) => Ok(releases),
        Err(curl_err) => Err((false, format!("{} (curl fallback: {})", last_err, curl_err))),
    }
}

async fn fetch_github_releases_via_curl(url: &str) -> Result<Vec<GhRelease>, String> {
    let out = tokio::process::Command::new("curl")
        .args([
            "-fsSL",
            "--connect-timeout",
            "15",
            "--max-time",
            "45",
            "-H",
            "User-Agent: Astrolabe-IDE",
            "-H",
            "Accept: application/vnd.github+json",
            url,
        ])
        .output()
        .await
        .map_err(|e| format!("failed to spawn curl: {}", e))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("curl exited with status {}", out.status)
        } else {
            stderr
        });
    }

    serde_json::from_slice::<Vec<GhRelease>>(&out.stdout)
        .map_err(|e| format!("JSON parse error: {}", e))
}

/// Download an archive to `dest` with `reqwest` (retry once, 15s connect timeout)
/// and automatic `curl -fL --retry 3` fallback if `reqwest` fails.
pub async fn download_file_resilient<F, Fut>(
    url: &str,
    dest: &Path,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", format_error_chain(&e)))?;

    let mut last_err = String::new();
    for attempt in 1..=2 {
        match try_reqwest_download(&client, url, dest, &mut on_progress).await {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = e;
                let _ = tokio::fs::remove_file(dest).await;
                if attempt == 1 {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        }
    }

    tracing::warn!("reqwest archive download failed ({}); trying curl fallback", last_err);
    download_via_curl(url, dest, &mut on_progress)
        .await
        .map_err(|curl_err| format!("{} (curl fallback: {})", last_err, curl_err))
}

async fn try_reqwest_download<F, Fut>(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    on_progress: &mut F,
) -> Result<(), String>
where
    F: FnMut(u64, u64) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let res = client
        .get(url)
        .header("User-Agent", "Astrolabe-IDE")
        .send()
        .await
        .map_err(|e| format!("Download failed: {}", format_error_chain(&e)))?;

    if !res.status().is_success() {
        return Err(format!("Download returned HTTP {}", res.status().as_u16()));
    }

    let total = res.content_length().unwrap_or(0);
    let mut downloaded: u64 = 0;
    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|e| format!("File create error: {}", e))?;
    let mut stream = res.bytes_stream();

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("Stream read error: {}", format_error_chain(&e)))?;
        file.write_all(&bytes)
            .await
            .map_err(|e| format!("Disk write error: {}", e))?;
        downloaded += bytes.len() as u64;
        on_progress(downloaded, total).await;
    }
    file.flush()
        .await
        .map_err(|e| format!("Disk flush error: {}", e))?;
    Ok(())
}

async fn download_via_curl<F, Fut>(
    url: &str,
    dest: &Path,
    on_progress: &mut F,
) -> Result<(), String>
where
    F: FnMut(u64, u64) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let mut child = tokio::process::Command::new("curl")
        .args([
            "-fL",
            "--silent",
            "--show-error",
            "--retry",
            "3",
            "--retry-delay",
            "2",
            "--connect-timeout",
            "15",
            "--max-time",
            "600",
            "-A",
            "Astrolabe-IDE",
            "-o",
        ])
        .arg(dest)
        .arg(url)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("failed to spawn curl: {}", e))?;

    let mut stderr_pipe = child.stderr.take();
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            if status.success() {
                let final_bytes = tokio::fs::metadata(dest).await.map(|m| m.len()).unwrap_or(0);
                on_progress(final_bytes, final_bytes).await;
                return Ok(());
            }
            let mut err_buf = String::new();
            if let Some(ref mut pipe) = stderr_pipe {
                use tokio::io::AsyncReadExt;
                let _ = pipe.read_to_string(&mut err_buf).await;
            }
            let _ = tokio::fs::remove_file(dest).await;
            let msg = err_buf.trim();
            return Err(if msg.is_empty() {
                format!("curl exited with status {}", status)
            } else {
                msg.to_string()
            });
        }
        if let Ok(meta) = tokio::fs::metadata(dest).await {
            on_progress(meta.len(), 0).await;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug)]
    struct InnerErr(&'static str);
    impl std::fmt::Display for InnerErr {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "{}", self.0)
        }
    }
    impl Error for InnerErr {}

    #[derive(Debug)]
    struct OuterErr(&'static str, InnerErr);
    impl std::fmt::Display for OuterErr {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "{}", self.0)
        }
    }
    impl Error for OuterErr {
        fn source(&self) -> Option<&(dyn Error + 'static)> {
            Some(&self.1)
        }
    }

    #[test]
    fn formats_full_error_source_chain() {
        let err = OuterErr("Download failed", InnerErr("tls handshake timed out"));
        assert_eq!(
            format_error_chain(&err),
            "Download failed: tls handshake timed out"
        );
    }
}
