---
name: deep-internet-research
description: >
  Conduct multi-round internet research with primary-source verification, claim triangulation,
  recency checks, and cited synthesis via searchWeb, fetchWebPage, and createDoc.
license: Apache-2.0
allowed-tools:
  - searchWeb
  - fetchWebPage
  - createDoc
  - browserNavigate
  - browserReadPage
---

# Deep Internet Research

Use this skill for technical research, product comparisons, up-to-date API/library lookups, market/landscape surveys, or fact-checking where snippets are not enough.

## Research Protocol

1. **Decompose the Question First**
   - Split broad questions into 3–5 concrete sub-questions (facts needed, constraints, date sensitivity, comparisons).
   - Check the current year/date from system context so queries target current versions rather than stale tutorials.

2. **Multi-Round `searchWeb` + Primary `fetchWebPage` Verification**
   - Run targeted searches with exact version/product/error terms rather than long sentences.
   - **Never stop at search summaries alone** for technical specs, breaking changes, benchmarks, or pricing: open the actual primary URLs (official docs, GitHub releases/issues, specs, benchmarks, RFCs) with `fetchWebPage`.
   - For JS-rendered documentation or interactive pages where `fetchWebPage` returns minimal text, inspect with `browserNavigate` + `browserReadPage`.

3. **Triangulate & Resolve Conflicts**
   - Prefer primary sources (vendor docs, official changelogs, source code, papers) over secondary blogs or SEO aggregators.
   - When two sources disagree, note the version, date, or hardware context behind each claim and state the uncertainty explicitly instead of picking one silently.
   - Never fabricate metrics, benchmark numbers, prices, or URLs not directly read in fetched pages or search output.

4. **Synthesize Clearly**
   - Lead with a crisp **Executive Summary / Recommendation**.
   - Use comparison tables for trade-offs (pros, cons, limits, pricing, compatibility).
   - Attach inline clickable source links next to non-obvious claims.
   - For multi-page research dossiers or architecture guides, save a clean Markdown report via `createDoc` instead of flooding chat.
