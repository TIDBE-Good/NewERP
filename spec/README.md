# AI Powered ERP Billing Software — Master Prompt Pack

A build-ready spec for an AI-assisted ERP covering procurement, inventory, manufacturing, sales, GST billing, payments, ledgers and accounting, aimed at Indian manufacturers, traders and distributors.

## What's inside

| File | Use it for |
|---|---|
| `01-master-prompt.md` | **The master prompt.** Self-contained: give this to your coding agent first. Overview, stack, v1 features, AI roadmap, roles, data model, key flows, design direction, edge cases, success criteria (with worked test numbers), assumptions. |
| `02-data-model.md` | Full table-by-table schema with types, constraints and immutability mechanisms. |
| `03-business-rules.md` | Posting pipeline, account mapping for every transaction, GST tax engine, costing (WAC/FIFO/manufacturing), margin protection, checkpoint lists, approval defaults, alerts, numbering, AI guardrails. |
| `04-phase-prompts.md` | Copy-paste kickoff prompts for Phase 0 (assessment) through Phase 10, each with exit criteria. |
| `reference/original-brief.txt` | Your original instruction, kept for reference. |

## How to use it

1. Put the four `.md` files in your repository root (or a `/spec` folder).
2. Tell your agent: *"Read 01-master-prompt.md, 02-data-model.md and 03-business-rules.md. Then run Phase 0 from 04-phase-prompts.md."*
3. Review the assessment, then paste Phase 1, and continue one phase at a time. Don't start the next phase until the previous phase's exit check works for you.

For an AI app builder (Lovable, Bolt, v0, Replit) instead of a coding agent: paste only `01-master-prompt.md`, delete the stack table in Section 2, and ask for Phase 1–2 scope first. These tools struggle with a spec this large in one go.

## Before you run it

Review **Section 11 (Assumptions)** in `01-master-prompt.md`. The main ones:
- v1 covers the full non-AI ERP; AI comes in Phase 8.
- Default stack is TypeScript, React, NestJS, PostgreSQL, Prisma and Redis.
- Defaults: weighted-average costing, no negative stock, and sales below the margin need approval.
- No GST rates ship as authoritative. Test numbers are illustrative.
- There is no live GST filing, e-invoice or e-way bill integration in v1.
