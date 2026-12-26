---
name: spreadsheet-document-ops
description: >
  Inspect, transform, and create CSV, TSV, XLSX, JSON, and PDF files safely with Python or
  DuckDB while enforcing schema, formula, and row-count assertions.
license: Apache-2.0
allowed-tools:
  - viewFile
  - listDir
  - runCommand
  - createFile
  - createDoc
---

# Spreadsheet & Document Operations

Use this workflow when reading, cleaning, merging, auditing, or generating CSV, TSV, XLSX, JSON/NDJSON, or PDF documents.

## Safe Processing Protocol

1. **Inspect Format & Schema First**
   - Check file sizes, encoding (UTF-8/BOM), delimiters, sheet names, header offsets, and sample rows via `runCommand` before transforming.
   - Never load large spreadsheets or JSON blobs directly into context; query or stream with Python (`openpyxl`, `pandas`, `csv`, `pypdf`/`pdfplumber`) or `duckdb`.

2. **Format-Specific Best Practices**
   - **CSV / TSV**: Specify `encoding='utf-8'`, `newline=''`, explicit delimiter/quoting, and preserve leading-zero identifiers (ZIPs, IDs) as strings rather than coercing to integers.
   - **XLSX**: Use `openpyxl` (`data_only=True` when reading cached values; preserve or write real Excel formulas like `=SUM(...)` when creating workbooks rather than hardcoding totals). Set column widths and number/currency/date formats cleanly.
   - **JSON / NDJSON**: Validate schema, preserve numeric/boolean types, and stream line-by-line for large NDJSON logs.
   - **PDF**: Extract text/tables carefully (check multi-page tables and scanned pages); verify rendered layout when generating PDFs.

3. **Mandatory Verification Assertions**
   - Assert input vs. output **row counts**, required columns, key uniqueness, expected null rates, and cross-foot totals in your script (`assert ...`).
   - Re-open every generated output file in a quick verification command to confirm it parses cleanly with zero formula syntax errors or truncated rows.
