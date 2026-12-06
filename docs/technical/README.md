# Technical Architecture, Crosscheck & Delivery Specs — Multiplexity (`0.3.0`)

> **Audited Documentation (`docs/product/`):**  
> - [`local-first-roadmap.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/local-first-roadmap.md) (Product Positioning, Pilot Strategy, Navigation & Decisions)
> - [`tickets.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/tickets.md) (Foundation `#1–#12`, Wave A `#13–#16`, Wave B `#17–#20`, Wave C `#21–#24`)
> - [`enterprise-integration-research.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/enterprise-integration-research.md)
> - [`plugin-and-toolbox-research.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/plugin-and-toolbox-research.md)
> - [`ai-provider-research.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/ai-provider-research.md)
> - [`multiplexity-pages-complete.figcraft`](../design/multiplexity-pages-complete.figcraft) (`16` pages) & [`multiplexity-uiux-redesign.figcraft`](../design/multiplexity-uiux-redesign.figcraft) (`13` pages)  
> **Codebase Crosscheck:** `main` @ `7a003b0` and its audit follow-up. Historical baseline: [`docs/qa-audit-report.md`](https://github.com/diezy-labs/multiplexity/blob/d5558256360b5404b4b74820a33428a505559f6a/docs/qa-audit-report.md)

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
- **[`agent-chat-panel.md`](agent-chat-panel.md)** — Chat and Codex panel delivery phases, runtime binding, acceptance criteria, and verification.
- **[`chat-workspace-tabs.md`](chat-workspace-tabs.md)** — Show tabs UX, Codex audit, tool contracts, and phased BE/FE delivery gates.

### Folder `docs/design/` (UI/UX & Figcraft Parity)
- **[`../design/README.md`](../design/README.md)** — Design Token Architecture & 16-page Figcraft-to-Code Parity Matrix.
- **[`../design/tasks-design.md`](../design/tasks-design.md)** — UI/UX Design tasks (`DES-TECH-01`..`04`).

---

## 2. Executive Crosscheck: PRD & Backlog (`#1–#24` + Work Board) vs Codebase Reality

| Scope | Crosschecked locally | Pilot evidence still required |
| :--- | :--- | :--- |
| Foundation and Waves A/B | Evidence Cases, redacted AI preview, local worktree and diff review, operation receipts, and offline Toolbox | OpenShift logs through a reviewed local diff with a real non-production service and approved provider |
| Wave C | Jira/SCM intake, Checkmarx/SARIF, Confluent metadata, and manually confirmed MCP calls scoped to probed read-only tools | Vendor authentication, tenant read permissions, trusted MCP server scopes, and a traceable ticket-to-checkout flow |
| Work Board and QA | Account-scoped Work Board, PostgreSQL multi-schema support, browser and accessibility gates | Windows release smoke and staging sign-off for the candidate under review |

See the [FRD](frd.md) for requirement-level status and [QA-TECH-06](tasks-qa.md#pilot-sign-off) for the staging gate.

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
