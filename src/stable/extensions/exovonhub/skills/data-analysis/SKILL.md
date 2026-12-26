---
name: data-analysis
description: >
  Perform rigorous exploratory data analysis (EDA), statistical summaries, SQL/DuckDB/pandas
  pipelines, and clean charts on CSV, Parquet, JSON, or logs with reproducible scripts.
license: Apache-2.0
allowed-tools:
  - viewFile
  - listDir
  - runCommand
  - createFile
  - createDoc
  - renderHtml
---

# Rigorous Data Analysis (EDA & Reporting)

Follow this workflow whenever analyzing datasets, telemetry logs, benchmarks, CSV/Parquet files, SQLite/DuckDB tables, or experiment metrics.

## Core Principles

1. **Inspect Schema & Data Health Before Computing Metrics**
   - Never trust column meanings or completeness blindly. Check row count, column dtypes, missing/null rates, duplicate keys, timestamp ranges, and min/max bounds first.
   - For large datasets (>50 MB), prefer **DuckDB** (`duckdb`), `sqlite3`, or streaming Python (`polars`/`pandas` chunking) over loading blobs into editor context.

2. **Compute Robust Statistics**
   - Always inspect distributions alongside averages: report **median, IQR / p25–p75, p95/p99, min/max, and sample size `N`** alongside means (which skew heavily on outliers).
   - Verify denominators, time-window alignment, and unit consistency (ms vs s, KB vs KiB, tokens/s) before comparing groups.

3. **Keep Scripts Reproducible**
   - Put reusable analysis in a small script (`analyze.py` or scratch script) runnable via `runCommand` so every printed number in your report comes directly from executed code.
   - Assert sanity invariants (e.g., subgroup counts sum to total `N`, percentages sum cleanly, no unintended NaN drops).

4. **Clear Visuals & Structured Findings**
   - Label axes with exact units, include `N`, highlight baselines, and avoid cluttered 3D/rainbow charts. You can preview interactive HTML/SVG/Canvas charts live with `renderHtml` or save PNG plots / Markdown reports via `createDoc`.
   - Structure reports as: **Key Findings -> Methodology & Sanity Checks -> Detailed Breakdown / Tables -> Next Decisions & Caveats**.
