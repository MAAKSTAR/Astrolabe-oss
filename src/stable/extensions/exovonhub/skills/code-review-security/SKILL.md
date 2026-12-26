---
name: code-review-security
description: >
  Conduct multi-pass diff reviews and security audits covering authz/authn, injection,
  path traversal, race conditions, N+1 queries, secret leaks, error handling, and regressions.
license: Apache-2.0
allowed-tools:
  - viewFile
  - multiReadFiles
  - grepSearch
  - semanticSearch
  - runCommand
  - createDoc
---

# Code Review & Security Audit

Perform structured, evidence-backed reviews on diffs, PRs, and modules. Never skim diffs in isolation—inspect surrounding callers, schemas, and tests.

## Multi-Pass Audit Protocol

1. **Pass 1 — Scope, Intent & Blast Radius**
   - Read the full changed files and trace upstream callers and downstream sinks with `grepSearch` / `multiReadFiles`.
   - Verify whether changes preserve public contracts, types, and migration compatibility.

2. **Pass 2 — Security Checklist**
   - **Authn & Authz**: Confirm authentication and object-level authorization checks run on every new route, RPC, or action (watch for missing tenant/owner checks).
   - **Injection**: Check SQL, shell commands, HTML/XSS, SSRF, regex ReDoS, and template interpolation for unparameterized user input.
   - **Path Traversal & File I/O**: Validate canonicalized paths (`path.resolve` + base-prefix boundary checks), symlink handling, and upload size/type limits.
   - **Secrets & Data Exposure**: Scan for hardcoded tokens, API keys, PII in logs/error responses, or overly broad API serialization.

3. **Pass 3 — Concurrency, Performance & Reliability**
   - **Race Conditions & Atomicity**: Check TOCTOU file/DB sequences, missing transactions/locks, stale cache invalidation, and uncancelled async effects.
   - **N+1 & Resource Bounds**: Flag loops issuing DB/network calls, unbounded queries without pagination, and missing timeouts.
   - **Error Handling & Regressions**: Flag swallowed exceptions, silent fallbacks masking failures, partial writes without rollback, and missing edge-case tests.

## Reporting Format

- Group findings by severity: **Critical -> High -> Medium -> Low**.
- Cite exact `file:line`, concrete exploit or failure path, and minimal corrective fix.
- If no defects are found, state the exact scope inspected and any untested paths.
