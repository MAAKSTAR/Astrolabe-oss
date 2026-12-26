---
name: verification-before-completion
description: >
  Enforce fresh end-to-end verification (build, typecheck, tests, runtime checks) after
  the final edit before claiming a task is complete or working.
license: Apache-2.0
allowed-tools:
  - runCommand
  - verifyHttpService
  - browserNavigate
  - browserReadPage
  - browserScreenshot
  - captureAppWindow
  - inspectImage
  - viewFile
---

# Verification Before Completion

**Iron Law: Zero completion or "tests pass" claims without fresh command/runtime output run AFTER the final edit.**

## Gate Checklist

1. **Identify Canonical Checks**
   - Check `package.json`, `Cargo.toml`, `pyproject.toml`, `Makefile`, or CI config to find the real typecheck, lint, test, and build commands for the project.

2. **Run Fresh After Final Edit**
   - Never rely on earlier test runs from before your last edit.
   - Never mask errors (`|| true`, skipped assertions, relaxed timeouts/expectations) just to turn output green.

3. **Actually Run & Exercise What You Built**
   - Load `useSkill("runtime-app-verification")` whenever you build or modify a runnable website, API, CLI, desktop GUI, or game.
   - For web/UI/Canvas/Three.js outputs: start the server, drive real interactions (`browserNavigate`, `browserClick`, `browserType`, `browserPressKey`), verify zero console errors (`browserReadPage`), and visually inspect `browserScreenshot`.
   - For backends/APIs: probe live routes with `verifyHttpService` and check server logs.
   - For native games/GUIs/visual generators: launch and confirm no crash/panic, then visually inspect captured window (`captureAppWindow`) or exported rendered frame PNGs (`inspectImage`).

4. **Read Complete Output & Verify Exit Codes**
   - Confirm exit code `0` and inspect exact passed/failed/skipped test counts.

5. **Report Only Directly Observed Facts**
   - Quote the exact commands run and the exact observed counts/results.
   - Ban unverified filler phrases like *"should work now"*, *"probably fixed"*, or *"all tests pass"* if only a filtered subset ran—state the exact scope and any remaining gaps clearly.
