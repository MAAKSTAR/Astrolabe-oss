---
name: systematic-debugging
description: >
  Investigate bugs through root-cause tracing, pattern comparison, single-variable hypothesis
  testing, and failing regression tests before writing fixes.
license: Apache-2.0
allowed-tools:
  - viewFile
  - multiReadFiles
  - grepSearch
  - semanticSearch
  - runCommand
  - applyPatch
  - multiReplaceFiles
---

# Systematic Debugging

**Iron Law: No production code fix without a verified root cause first.** Never guess-and-patch symptoms.

## Four-Phase Protocol

1. **Phase 1 — Reproduce & Trace Backward**
   - Read the **full** error message, stack trace, and logs before guessing.
   - Establish a reliable minimal reproduction (`runCommand`, unit test, or browser inspection).
   - Trace the bad value, state transition, or timing race backward from where it fails to where it originates.

2. **Phase 2 — Compare Against Working Code**
   - Use `grepSearch` / `viewFile` to inspect working sibling code paths line-by-line rather than skimming.
   - Check assumptions at boundaries (encoding, line numbers, async timing, cancellation, null/empty defaults, stale caches, path resolution).

3. **Phase 3 — Single-Variable Hypothesis Test**
   - State one concrete hypothesis (*"Failure occurs because X happens before Y"*).
   - Verify it with minimal targeted logging, test output, or single-site inspection before editing multiple files.

4. **Phase 4 — Test First, Then Fix**
   - Add or run a failing regression check reproducing the exact bug, apply the minimal root-cause fix, and re-run the full relevant suite cleanly.

## Three-Strikes Architecture Escalation

- If **3 independent fix attempts fail** on the same bug, **STOP patching**.
- Re-read the surrounding architecture, list what each failed hypothesis proved false, and either fix the underlying design flaw cleanly or explain the blocker to the user.
