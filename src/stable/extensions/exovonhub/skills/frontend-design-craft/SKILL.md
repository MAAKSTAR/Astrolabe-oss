---
name: frontend-design-craft
description: >
  Build and verify bespoke, production-grade UI/UX with intentional typography, palette
  hierarchy, anti-slop discipline, responsive checks, and live browser verification.
license: Apache-2.0
allowed-tools:
  - viewFile
  - multiReadFiles
  - createFile
  - applyPatch
  - multiReplaceFiles
  - runCommand
  - browserNavigate
  - browserReadPage
  - browserScreenshot
  - renderHtml
---

# Frontend Design Craft

Use this skill when designing, styling, refactoring, or auditing web interfaces, dashboards, landing pages, or component systems.

## Craft & Anti-Slop Principles

1. **Follow Existing System or Commit to One Aesthetic**
   - Inspect existing theme tokens, CSS variables, font stacks, and component primitives with `viewFile` / `grepSearch` before writing styles.
   - Avoid generic AI-slop tropes: gratuitous purple/neon gradients, uniform rounded cards everywhere, filler icons, or cluttered nested borders.

2. **Typography & Palette Hierarchy**
   - Establish a crisp hierarchy: intentional display/body scale, constrained line lengths, `tabular-nums` for metrics/tables, and clear weight contrast.
   - Use a disciplined palette: neutral surfaces, 1 primary interactive accent, and distinct semantic status colors (`success`, `warning`, `error`) meeting WCAG AA contrast (>= 4.5:1 text).

3. **Layout, Interaction & Modularity**
   - Design purposeful spacing, alignment, and visual rhythm; keep new UI components modular and concise (under 300 lines per file).
   - Implement real interactive states: `:hover`, `:focus-visible`, disabled, loading skeletons, empty states, and actionable error states.
   - Ensure keyboard navigation and responsive behavior across desktop and narrow mobile viewports without horizontal overflow.

4. **Mandatory Live Browser Verification**
   - Preview standalone concepts immediately with `renderHtml`, or inspect the running app via `browserNavigate` + `browserReadPage` + `browserScreenshot`.
   - Confirm zero console/runtime errors, clean alignment, readable contrast, and intact responsive layout after your final edit.
