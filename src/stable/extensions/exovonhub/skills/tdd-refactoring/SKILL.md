---
name: tdd-refactoring
description: >
  Implement features and refactors using Red-Green-Refactor test-driven cycles and clean
  modular decomposition under 300 lines per file.
license: Apache-2.0
allowed-tools:
  - viewFile
  - multiReadFiles
  - createFile
  - applyPatch
  - multiReplaceFiles
  - runCommand
---

# Test-Driven Development & Modular Refactoring

Use this workflow when adding new business logic, extracting helpers out of large files, or refactoring existing behavior safely.

## Cycle

1. **Design Clean Module Boundaries First**
   - Keep pure business logic, parsers, validators, and state transitions separated from UI/framework glue so they test cleanly in milliseconds.
   - Keep new or extracted files focused and well under 300–500 lines.

2. **RED — Write Failing Behavior Tests First**
   - Write focused tests covering the happy path, boundary cases (empty, malformed, max limits), and error paths.
   - Run the test runner (`runCommand`) to confirm the new test fails for the right reason before implementation.

3. **GREEN — Minimal Correct Implementation**
   - Implement clean, single-purpose functions with early returns and no duplicated logic.
   - Re-run tests to confirm green.

4. **REFACTOR — Simplify Without Breaking Green**
   - Extract shared helpers for repeated patterns, simplify nested conditionals, ensure concise docstrings on public APIs, and re-run both new tests and existing suite after final cleanup.
