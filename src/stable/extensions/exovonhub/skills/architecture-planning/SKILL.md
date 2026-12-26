---
name: architecture-planning
description: >
  Conduct pre-implementation reconnaissance, invariant mapping, modular <= 300 LOC file
  planning, risk analysis, and crisp submitPlan specifications before editing code.
license: Apache-2.0
allowed-tools:
  - viewFile
  - multiReadFiles
  - listDir
  - grepSearch
  - semanticSearch
  - submitPlan
  - createDoc
---

# Architecture & Implementation Planning

Use this workflow before multi-file features, structural refactors, schema/API changes, or unfamiliar subsystem edits.

## Planning Protocol

1. **Pre-Implementation Reconnaissance**
   - Map entrypoints, data flow, state stores, configuration, and existing tests with `listDir`, `grepSearch`, and `multiReadFiles`.
   - Identify existing helpers, base classes, and conventions to reuse instead of duplicating logic.

2. **Invariant & Boundary Mapping**
   - Document invariants that must never break: auth boundaries, idempotency, concurrency/locking, backward compatibility, error propagation, and resource cleanup.
   - Define crisp interfaces (types, inputs, outputs, failure modes) between modules before designing internals.

3. **Modular `<= 300` LOC Plan**
   - Decompose work into focused single-responsibility modules targeting `<= 300` lines each (never exceeding 500 lines for new/extracted files).
   - Separate pure domain logic, parsing, and validation from I/O, framework glue, and UI views so core logic is unit-testable.

4. **Risk Register & Verification Strategy**
   - List top 2–4 technical risks (edge cases, migration hazards, performance bottlenecks) and concrete mitigations.
   - Specify exact verification commands (typecheck, unit/integration tests, browser or runtime checks).

5. **Emit Crisp `submitPlan` Spec**
   - Present an ordered file-by-file plan naming exact paths, symbols, invariants, and verification steps via `submitPlan` (or save detailed design specs with `createDoc`).
