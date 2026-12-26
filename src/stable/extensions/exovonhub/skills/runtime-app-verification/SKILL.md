---
name: runtime-app-verification
description: >
  Actually launch, interact with, probe, and visually inspect websites, web apps,
  backends/APIs, CLI tools, desktop GUIs, and 2D/3D games you built before claiming completion.
license: Apache-2.0
allowed-tools:
  - runCommand
  - checkTerminalStatus
  - killProcess
  - verifyHttpService
  - browserNavigate
  - browserClick
  - browserType
  - browserPressKey
  - browserScroll
  - browserWait
  - browserReadPage
  - browserScreenshot
  - renderHtml
  - captureAppWindow
  - inspectImage
---

# Runtime App, Website & Game Verification

**Rule: Compiling or passing unit tests is necessary but NOT sufficient when you built an interactive website, web app, backend service, CLI, desktop app, or game. Launch it and verify real runtime behavior before finishing.**

## 1. Websites, SPAs & Web Games (HTML/React/Canvas/Three.js)
1. Start the dev/static server via `runCommand` (or render standalone widgets via `renderHtml`). Wait until it prints the listening URL.
2. Open the URL with `browserNavigate(url="http://127.0.0.1:PORT")`.
3. Immediately call `browserReadPage()` to confirm the page loaded and check `consoleErrors` is empty.
4. **Actually play / use what you built**:
   - Forms & navigation: `browserClick`, `browserType(..., pressEnter=true)`, `browserScroll`.
   - Web games (Canvas / WebGL / Three.js): send real game controls with `browserPressKey` (e.g. `ArrowRight`, `Space`, `w`, `a`, `s`, `d`, `Enter`), wait a beat with `browserWait(ms=600)`, and verify score/state updates.
5. Call `browserScreenshot(delaySeconds=1)` to visually inspect rendered layout, HUD, geometry/textures, alignment, and contrast (or read console errors again via `browserReadPage()`).
6. Stop any temporary background server via `killProcess(processId)` once verification passes.

## 2. Backend APIs, Full-Stack Services & Databases
1. Start the server via `runCommand`.
2. Probe live endpoints with `verifyHttpService`:
   - Health / home route (`expectedStatus=200`).
   - Core create/read/update workflow (`POST`/`GET`) with realistic JSON payloads.
   - Invalid input / missing resource (`400`/`404`) so error handling is verified, not crashing with `500`.
3. Inspect server logs via `checkTerminalStatus` for unhandled exceptions or warnings, then stop the server via `killProcess`.

## 3. Native Games & Desktop Apps (Rust macroquad/Bevy/eframe, Python pygame/tk, C++/SDL, Electron/Tauri)
1. Build first (`cargo check` / `cargo build` / `npm run build`).
2. **Visual + Runtime Smoke Check**:
   - Launch the app with `runCommand` and confirm it stays alive for a few seconds without panicking or exiting nonzero.
   - Capture its rendered output using `captureAppWindow(windowTitle="...", delaySeconds=2)` OR if the compositor blocks capture / runs headless, add an unobtrusive `--smoke-frame <path.png>` or unit render test that saves 1–2 rendered frames to `.exovon/screenshots/` after stepping game ticks/camera, then inspect pixels directly with `inspectImage(relativePath=".exovon/screenshots/frame.png")`.
   - Confirm geometry, lighting, HUD/text, and state progression look right before terminating the test process (`killProcess`).

## 4. CLI Tools & Scripts
1. Run `--help`, valid representative inputs (plus piped/file inputs), and invalid input edge cases via `runCommand`.
2. Verify exact exit codes, stdout/stderr, and any generated output files (`viewFile` / `inspectImage`).

## Context Discipline During Verification
- Probe targeted endpoints and capture concise screenshots — do NOT dump megabytes of server logs into chat.
- If an edit fails with line-numbered context in the error output, fix it directly in the next edit instead of re-reading the file.
