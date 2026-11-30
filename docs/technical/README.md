# Technical Architecture, Crosscheck & Delivery Specs — Multiplexity (`0.3.0`)

> **Role:** Technical Lead / Software Architect ([`/technical-lead`](file:///C:/Users/90188094/.gemini/config/skills/technical-lead/SKILL.md))  
> **Audited Documentation (`docs/product/`):**  
> - [`local-first-roadmap.md`](../product/local-first-roadmap.md) (Product Positioning, Pilot Strategy, Navigation & Decisions)  
> - [`tickets.md`](../product/tickets.md) (Foundation `#1–#12`, Wave A `#13–#16`, Wave B `#17–#20`, Wave C `#21–#24`)  
> - [`enterprise-integration-research.md`](../product/enterprise-integration-research.md)  
> - [`plugin-and-toolbox-research.md`](../product/plugin-and-toolbox-research.md)  
> - [`ai-provider-research.md`](../product/ai-provider-research.md)  
> - [`multiplexity-pages-complete.figcraft`](../product/multiplexity-pages-complete.figcraft) (`16` pages) & [`multiplexity-uiux-redesign.figcraft`](../product/multiplexity-uiux-redesign.figcraft) (`13` pages)  
> **Codebase Verified:** `feat/work-board` @ `cc3032d` (PR #3 -> `main`) & [`docs/qa-audit-report.md`](../qa-audit-report.md)

---

## 1. Document Index

### Folder `docs/technical/` (BE / FE / QA & Architecture)
- **[`frd.md`](frd.md)** — Functional Requirements Document (Goals `G1`–`G4`, Pilot KPIs, `FR-*` trace matrix, NFRs).
- **[`architecture-c4.md`](architecture-c4.md)** — C4 Diagrams (L1/L2/L3), Dynamic Flows, ADRs (`ADR-001`..`004`), and STRIDE Threat Model.
- **[`api-contract.md`](api-contract.md)** — Executable REST / SSE / Socket.IO API Contract covering implemented endpoints and contract-first deltas for open slices (`#21`–`#24`, `BE-TECH-01`..`07`).
- **[`database-design.md`](database-design.md)** — SQLite WAL ERD, AES-256-GCM encryption boundaries, and expand-and-contract migration plan (`ai_connections`, `pilot_connectors.config_json`, PostgreSQL schemas).
- **[`tasks-backend.md`](tasks-backend.md)** — Backend tasks (`BE-TECH-01`..`07`).
- **[`tasks-frontend.md`](tasks-frontend.md)** — Frontend tasks (`FE-TECH-01`..`06`).
- **[`tasks-qa.md`](tasks-qa.md)** — QA tasks (`QA-TECH-01`..`06`).

### Folder `docs/design/` (UI/UX & Figcraft Parity)
- **[`../design/README.md`](../design/README.md)** — Design Token Architecture & 16-page Figcraft-to-Code Parity Matrix.
- **[`../design/tasks-design.md`](../design/tasks-design.md)** — UI/UX Design tasks (`DES-TECH-01`..`04`).

---

## 2. Executive Crosscheck: PRD & Backlog (`#1–#24` + Work Board) vs Codebase Reality

> [!NOTE]
> Contrary to stale notes inside `local-first-roadmap.md` and `#1–#12` *What to build* blocks (which were authored on 25 Nov 2026 before Waves A/B/C and `feat/work-board`), the actual codebase at `feat/work-board @ cc3032d` **already implemented most of Foundation `#1–#20`** plus legacy Node/Electron removal. Below is the exact fact-checked state as observed directly in source files.

### Summary Scorecard

| Scope | Backlog / PRD Items | Implemented & Verified | Partial / Gap Open | Critical Gaps Summary |
| :--- | :--- | :--- | :--- | :--- |
| **Foundation + Wave A (`#1–#16`)** | Evidence Case, SARIF, AI Preview + Chat, Git Worktree Apply/Check, Investigate, Workspace, Activity, Bamboo/Sonar | **Yes** (`cases.rs`, `git_apply.rs`, `ops.rs`, `connectors.rs`, `Investigate.tsx`, `Workspace.tsx`, `Activity.tsx`) | Minor gap | `add_evidence` (`cases.rs:165`), `fetch_ci_run` (`connectors.rs:588`), and `save_jira_draft` (`connectors.rs:705`) call base `redact()` rather than user custom `redact_for_user()` (`BE-TECH-02`). |
| **Wave B (`#17–#20`)** | Real OpenShift Restart, VM/Kong Preview + Receipt, Offline Toolbox, Policies, Legacy Cleanup | **Yes** (`OpsPreviewDialog.tsx`, `ops.rs`, `policies.rs`, `src/lib/toolbox/`, `PrettifyModal.tsx`) | Minor gap | `tests/rust/browser-smoke.cjs` & `run-browser.cjs` still `require('electron')` after `electron` package removal (`QA-TECH-01`); `PrettifyModal.tsx` still uses manual overlay div instead of `Dialog.tsx` (`FE-TECH-05`). |
| **Wave C (`#21–#24`)** | Bitbucket/GHES + Jira, Checkmarx + Lockfile, Confluent Lag/Schemas, Sandboxed MCP | **Partial** (`scm/*`, `jira_drafts`, `confluent` `/topics`, `mcp.rs` HTTP RPC) | **Yes (`4` Open Slices)** | 1) `#21`: No Jira issue/JQL read; Bitbucket/GHES inside `fetch_ci_run` falls back to raw text.<br/>2) `#22`: Checkmarx lacks `cxone`/`cxsast`/`sca` editions, OAuth flow, SCA lockfile matching, and cross-source SARIF dedup (`connectors.rs:329,554`).<br/>3) `#23`: Confluent only reads `/topics`; missing consumer lag, Schema Registry, and Save-to-Case (`connectors.rs:609`, `Confluent.tsx`).<br/>4) `#24`: Backend `/api/mcp/{id}/call` works (`mcp.rs:303`), **but FE has 0 UI/HITL modal calling it** (`Library.tsx` / `IntegrationsSettings.tsx`). |
| **Cross-Cutting Audit & Track D (`Work Board`)** | Multi-user isolation, PG multi-schema, `Work Board` (`/board`) | `Work Board` (`/board`) **Implemented** (`board/*`, `Board.tsx`, `53/53` Cargo tests, `410/410` Vitest) | **3 Open Audit Items** | 1) `ai_connections` & `ai_settings` lack `user_id` scoping (`schema.sql:64,126` vs per-user `ai_provider_profiles`) (`BE-TECH-01`).<br/>2) PostgreSQL metadata hardcodes `'public'` schema (`databases.rs:606`) (`BE-TECH-06`).<br/>3) Release binary `multiplexity-desktop.exe` needs rebuild (`QA-TECH-05`) & WCAG 2.2 AA E2E pending (`QA-TECH-02`). |

---

## 3. Parallel Execution Order (Phase Dependency Map)

```mermaid
flowchart LR
    BE1["BE-TECH-01: ai_connections user_id isolation"] --> QA3["QA-TECH-03: Multi-user BOLA & HITL Smoke"]
    BE2["BE-TECH-02: redact_for_user + DNS SSRF guard"] --> BE3["BE-TECH-03: Checkmarx + Lockfile (#22)"]
    BE2 --> BE4["BE-TECH-04: Confluent Lag + SR (#23)"]
    BE2 --> BE5["BE-TECH-05: Jira Read + SCM Intake (#21)"]

    D1["DES-TECH-01: MCP HITL Runner Modal"] --> FE1["FE-TECH-01: MCP Tool Runner UI (#24)"]
    D2["DES-TECH-02: Checkmarx SCA & Jira/PR Cards"] --> FE3["FE-TECH-03: Checkmarx UI (#22)"]
    D2 --> FE4["FE-TECH-04: Jira/PR Investigate Intake (#21)"]
    D3["DES-TECH-03: Confluent Lag/SR Layout"] --> FE2["FE-TECH-02: Confluent UI (#23)"]
    D4["DES-TECH-04: PG Schema + Dialog + WCAG Tokens"] --> FE5["FE-TECH-05: DB Schema Picker & PrettifyModal"]

    BE3 --> FE3
    BE4 --> FE2
    BE5 --> FE4
    BE6["BE-TECH-06: PG Multi-Schema Query"] --> FE5
    FE1 & FE2 & FE3 & FE4 & FE5 --> QA4["QA-TECH-04: Wave C Contract Suite"]
    QA1["QA-TECH-01: Playwright Migration"] --> QA2["QA-TECH-02: WCAG 2.2 AA Scan"]
    QA3 & QA4 & QA2 --> QA5["QA-TECH-05: Release Desktop Build & Smoke"] --> QA6["QA-TECH-06: Pilot Staging UAT GO"]
```
