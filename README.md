# ClauseFinder

Offline-first, single-file Engineering Specification & Contract Clause Search application with exact **Document Name**, **Clause Number**, and **Physical / Footer Page Number** citations.

## Run Online (GitHub Pages)

Once GitHub Pages is enabled for this repository (**Settings → Pages → Deploy from a branch → `main` / `/ (root)`**), open:

`https://gksingh84.github.io/clause-finder/`

All PDF parsing, search indexing, and `IndexedDB` storage still run 100% locally in your browser — no PDFs leave your device.

## Run 100% Offline

Download [ClauseFinder.html](./ClauseFinder.html) and double-click it directly in Microsoft Edge or Google Chrome (`file://` protocol — zero server, zero installation, zero internet required).

## Key Features

- **Exact Clause & Page Tracking:** Extracts clauses across page boundaries (`1.1`, `2.3.4`, `14.2.1.3`, `Clause 4.2`, `SECTION-III`, `Section 5.1`, `Art. 12(b)`, `TS-04.01`, `Annexure-A`) and extracts footer page numbers when present.
- **Fast Search Modes:** `Smart Synonyms + BM25` (with ≥90% stem/fuzzy matching), `Ask Question (Q&A)` (Pure-JS extractive + optional local Ollama RAG), `Exact Phrase`, and `Clause Number Only`.
- **Cross-Document Comparison:** Side-by-side comparison columns across uploaded PDFs (`Compare Docs`).
- **Cited Standards Index & Cross-References:** Clickable `IS` / `ASTM` / `BS` / `IEC` / `IEEE` standards index and inline clickable clause references.
- **Pre-Bid Review Worksheet & Reports:** Pin clauses with Status (`For Review`, `Compliant`, `Clarification Sought`, `Deviation Proposed`), Discipline, and Remarks; export Query Tables & Summaries or Pre-Bid Worksheets to CSV or Printable HTML.

## Build & Verification

```powershell
python build.py
node verify_headless.mjs
```
