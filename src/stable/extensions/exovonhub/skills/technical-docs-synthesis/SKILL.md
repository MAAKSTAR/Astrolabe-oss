---
name: technical-docs-synthesis
description: >
  Write verified READMEs, ADRs, API docs, and postmortems using createDoc or Markdown files
  backed strictly by directly observed file paths, symbols, and command outputs.
license: Apache-2.0
allowed-tools:
  - viewFile
  - multiReadFiles
  - listDir
  - grepSearch
  - semanticSearch
  - runCommand
  - createDoc
  - createFile
  - applyPatch
---

# Technical Documentation Synthesis

Use this skill for READMEs, Architecture Decision Records (ADRs), API references, runbooks, and incident postmortems.

## Grounding & Precision Rules

1. **Verify Every Claim in Source**
   - Never document file paths, symbol names, CLI flags, environment variables, endpoints, or defaults from memory.
   - Read actual source, manifests (`package.json`, `pyproject.toml`), and configs via `multiReadFiles` / `grepSearch` before writing.
   - Only cite commands and behaviors you directly observed or executed via `runCommand`.

2. **Structure by Document Type**
   - **README / Guide**: Purpose, prerequisites, minimal quickstart, verified config/env table, common workflows, troubleshooting.
   - **ADR**: Context & constraints, Decision, Alternatives considered (with trade-offs), Consequences & migration notes.
   - **API Reference**: Auth, endpoint/function signature, request/response schemas, error codes, copy-pasteable examples.
   - **Postmortem**: Summary & impact, exact UTC timeline, verified root cause, contributing factors, concrete owners/action items.

3. **Concise Formatting & Delivery**
   - Lead with the core takeaway; prefer scannable tables, numbered steps, and minimal working examples over prose walls.
   - Use `createDoc` for standalone architecture docs, guides, or postmortem reports, and `createFile` / `applyPatch` for repository Markdown updates.
   - Run a final cross-check of all referenced paths, symbols, and relative links before finishing.
