# Appendix C — Phase-by-Phase Kickoff Prompts

Use these one at a time with your coding agent after it has read `01-master-prompt.md`, `02-data-model.md` and `03-business-rules.md`. Each phase must leave the app running and its tests green before the next starts. Paste the block, let the agent finish, check the exit criteria yourself, then move on.

Every phase ends with the agent reporting:
1. What was implemented  2. What is functional (with how to try it)  3. What is not yet implemented  4. Exact run command  5. Test results (counts + any failures)  6. Next phase

---

## Phase 0 — Repository assessment (no code changes)

```
Read 01-master-prompt.md, 02-data-model.md and 03-business-rules.md fully.
Inspect this repository: folder structure, frameworks, frontend, backend, database, ORM,
dependencies, existing modules and features, build/test status, and current errors (run the
build and tests and report output). Produce docs/ASSESSMENT.md with: what exists, what works,
what is broken, gaps against the master prompt, and a decision on the stack (keep existing
stack if workable; otherwise the stack in Section 2) with a 3-line justification. Then produce
docs/PLAN.md mapping Phases 1–10 to concrete tasks for THIS repo. Do not modify code yet.
```
**Exit:** assessment and plan exist; you agree with the stack decision.

---

## Phase 1 — Foundation

```
Implement Phase 1: monorepo/project setup, docker-compose (postgres, redis, minio), env config,
migrations, logging, error handling, OpenAPI. Auth (Argon2id, session cookies, CSRF, lockout,
TOTP MFA, admin password reset). Company setup wizard (multi-company, branches, warehouses,
locations, fiscal years). Users, employees, roles, permission registry, scoped role assignment,
backend guards on every endpoint. Design system (tokens, all base components, table, forms,
modal, drawer, toast, status badge, checkpoint panel, empty/loading/error states). App shell
with permission-aware sidebar, top bar, breadcrumbs, command palette, company/branch switcher,
Hindi i18n scaffold. Audit log (append-only, hash chain) and notification centre infrastructure.
Dashboard page with real (initially zero) widgets and honest "Coming in Phase N" placeholders.
Seed: one demo company clearly labelled SAMPLE, an Owner user, role templates.
Tests: auth, permission denial (403) incl. cross-company by ID, audit hash chain verify.
```
**Exit:** sign in, create a second company and a Warehouse Staff user who cannot see Accounting in UI *or* API.

---

## Phase 2 — Master data

```
Implement Phase 2: units, product categories, products (all fields in 02-data-model A.3),
barcodes, images, per-product unit conversions with validation, HSN/SAC master, tax_rates with
effective dates and verification workflow (Unverified → Verified with source note), parties
(suppliers/customers) with GSTIN format+checksum validation and state derivation, addresses,
contacts, bank details, supplier_products, price lists, price_history on every price change,
opening balances (stock and parties) posted through the posting pipeline skeleton.
Bulk import from Excel/CSV for products and parties with a validation preview.
Global search across products, parties and documents.
Tests: conversion maths (2 Carton = 1,000 Pcs), invalid conversions rejected, GSTIN validator
(valid, wrong checksum, wrong state), tax-rate resolution by date, unverified-rate policy.
```
**Exit:** import 50 products and 20 parties from a spreadsheet; every price edit shows in history.

---

## Phase 3 — Procurement

```
Implement Phase 3 on top of the PostingService, TaxEngine, StockService, JournalBuilder and
CheckpointEngine from 03-business-rules (build these core services now, fully unit-tested):
requisitions, RFQs (PDF/email/WhatsApp share link), supplier quotations, landed-cost comparison,
POs with approval rules, GRN with all quantity buckets/batch/expiry/serial/QC statuses and
location routing, purchase invoices with 3-way match and landed-charge apportionment, purchase
returns with debit notes, supplier ledger, supplier statement PDF, payables ageing, supplier
payments with split modes and allocation. Number series. Document templates for PO and debit note.
Tests: Section 10 purchase test end-to-end via API; duplicate bill blocked; qty billed > received
blocked; PO approval threshold; trial balance balanced after every test.
```
**Exit:** the Section 10 purchase test passes and the supplier ledger, stock ledger and trial balance agree.

---

## Phase 4 — Inventory

```
Implement Phase 4: stock ledger UI per product (filters, running balance, drill to source),
stock summary/valuation by warehouse/location/batch, transfers (dispatch → in-transit → receive,
with damaged-in-transit), reservations with expiry, stock adjustments with approval, full and
cycle counts (freeze, count entry on tablet with scanner, variance review, post as adjustment),
nightly reconciliation job + report, batch/serial/expiry tracking UI, FEFO suggestions,
barcode label printing, camera barcode scanning, low/out/dead/slow/fast/ageing reports,
WAC costing (and FIFO layers only if you expose the FIFO setting).
Tests: concurrency (two parallel issues of the last unit → one fails), negative stock policy,
expired batch block, reconciliation detects an injected mismatch, transfer quantities.
```
**Exit:** a physical count with variances posts only after approval and appears in the stock ledger with its source.

---

## Phase 5 — Sales & billing

```
Implement Phase 5: quotations, sales orders with reservation, delivery challans, tax invoices
(B2B/B2C, inclusive/exclusive, charges, cess, round-off, amount in words), counter billing screen
(keyboard-first, barcode-first, split payment dialog, thermal print), price resolution and
margin protection (03 B.5) with approval flow and manager PIN, credit-limit checks, receipts
with split modes/allocation/advances/cheque lifecycle, sales returns with condition-based stock
routing and credit notes, customer ledger, statements, receivables ageing, payment reminders
(email + WhatsApp link). Template designer with live preview for invoice, estimate, quotation,
proforma, challan, credit note, receipt; PDF A4/A5/80mm; print; email.
Tests: Section 10 sales, split payment and return tests; inter-state IGST; inclusive-price
rounding; below-margin blocked without approval; over-return rejected; posted invoice immutable.
```
**Exit:** bill a walk-in customer with three payment modes in under 30 seconds using only the keyboard and scanner.

---

## Phase 6 — Manufacturing

```
Implement Phase 6: versioned BOMs (inputs, by-products/scrap, cost lines, QC params, approval,
single active version), production orders with availability check and max-producible calculation,
reservation, material issue (FEFO batch picking) to WIP, material return, output/wastage/scrap
recording, QC inspection, production receipt with cost per 03 B.4, close with variance report,
batch genealogy (backward and forward trace views), FG HSN/GST independent verification check.
Tests: Section 10 manufacturing test (₹100.0000/unit, WIP nets to 0), abnormal wastage posting,
issue beyond requirement needs approval, FG cannot post with unverified tax rate, genealogy trace
from a sales invoice back to the supplier purchase invoice.
```
**Exit:** from a sold FG batch, one click shows the supplier, purchase invoice and RM batch it came from.

---

## Phase 7 — Accounting & GST

```
Implement Phase 7: chart of accounts UI, posting-rule mapping UI, manual journals, contra,
receipt/payment vouchers, expenses, cash book, bank book, day book, general ledger with drill-down,
trial balance, P&L, balance sheet, cash flow (indirect), bank reconciliation with CSV import and
matching, fiscal period lock/unlock with audit, GST reports (sales/purchase summary, HSN summary,
B2B/B2C, input vs output, liability by period, note adjustments), GSTR-1/3B-style preparation
exports clearly labelled "not filed". Owner dashboard fully wired to daily_summaries + live queries.
Reports module: filters, drill-down, Excel/CSV/PDF export (permission-checked, audited), print.
Tests: trial balance = 0 difference after full test suite; balance sheet balances; P&L equals
sum of income − expense journal lines; GST summary equals sum of document_tax_lines; locked
period rejects postings; dashboard totals equal report totals.
```
**Exit:** v1 complete — run every check in Section 10 of the master prompt.

---

## Phase 8 — AI

```
Implement Phase 8 per Section 4 and 03 B.10: AiService provider abstraction (configurable via env;
app must work with AI disabled), context-aware assistant panel, read-only permission-checked tool
functions (low stock, product ledger, overdue receivables/payables, top/least profitable products,
margin trend, max producible, reorder suggestion, daily summary, unusual transactions), draft-and-
confirm actions for purchase entry, invoice, stock transfer, OCR of supplier bills with field
confidence and side-by-side review, voice input (English/Hindi) and handwriting input feeding the
same draft flow, supplier scoring and reorder maths from ERP data, enquiry/RFQ/WhatsApp drafting,
external market research only via a configured provider with source/date/confidence and
Unverified badges, ai_activity_logs viewer for admins.
Tests: assistant respects permissions (Sales Executive cannot get cost); AI cannot post;
OCR draft requires confirmation; with no provider configured every AI surface shows "AI not
configured" and the rest of the app works.
```
**Exit:** ask "Which suppliers should I pay this week?" and get an answer with links that matches the payables report.

---

## Phase 9 — Security & automation hardening

```
Implement Phase 9: full approval-rule editor (levels, amounts, roles, sequential/any-of),
alert rules and scheduling (03 B.8) with dedup, email notifications, suspicious-activity
detection, export restrictions and watermarking, session management UI (view/revoke),
MFA enforcement per role, rate limiting, security headers/CSP, file-upload hardening,
secrets handling review, scheduled backups with retention, tested restore runbook
(docs/RUNBOOK.md), employee offboarding (one action revokes access everywhere).
Tests: OWASP-style API tests (authz bypass by ID, CSRF, XSS payloads in names rendered safely,
SQL injection strings in search), restore from backup into a fresh DB and verify trial balance.
```
**Exit:** a restored backup produces identical trial balance and stock valuation.

---

## Phase 10 — Testing & deployment

```
Implement Phase 10: complete the automated suite (unit for engines, API integration with
Testcontainers, Playwright E2E for the four key flows on desktop and tablet viewports),
performance test with 100k products / 1M stock movements (search < 300 ms, posting p95 < 1 s),
accessibility pass (keyboard, contrast, labels), production Dockerfiles, compose/k8s example,
health checks, structured logs, migration-on-deploy strategy, README with exact commands,
docs/ARCHITECTURE.md, docs/POSTING_RULES.md, docs/ASSUMPTIONS.md updated, and a final report
against all 40 acceptance criteria marking each Pass/Fail with evidence.
```
**Exit:** every acceptance criterion marked Pass with evidence, or Fail with an honest reason and plan.
