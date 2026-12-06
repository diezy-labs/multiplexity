# QA Team Tasks — Test Automation, Security & Release Gates (`0.3.0`)

> **Owner Role:** QA (`SDET / Quality Architect`)  
> **Reference Audit & Strategy:** [`docs/qa-audit-report.md`](https://github.com/diezy-labs/multiplexity/blob/d5558256360b5404b4b74820a33428a505559f6a/docs/qa-audit-report.md), [`api-contract.md`](api-contract.md), [`docs/design/tasks-design.md`](../design/tasks-design.md)
> **Goal:** Transition release gate from **CONDITIONAL GO** (`feat/work-board @ cc3032d`) to full **GO** across Web + Tauri Desktop.

---

## Phase 0 — Broken & Stale Test Gate Repairs

- [x] **`QA-TECH-01` `[P0]` Migrate `tests/rust/browser-smoke.cjs` & `run-browser.cjs` from Legacy `electron` to Playwright/Chromium**
  - **Dependencies:** None (unblocks `npm run rust:browser:test` & `npm run web:test`)
  - **Target Files:** [`tests/rust/run-browser.cjs`](../../tests/rust/run-browser.cjs), [`tests/rust/browser-smoke.cjs`](../../tests/rust/browser-smoke.cjs), [`package.json`](../../package.json)
  - **Technical Scope:**
    - Legacy `electron` was removed from `package.json`, causing `npm run rust:browser:test` to fail immediately (`Cannot find module 'electron'`).
    - Replace `require('electron')` runner with Playwright (`chromium.launch({ headless: true })`, or Chrome/Edge channel auto-detection if Playwright browser cache unavailable in airgapped env) preserving existing checks (`verifyLibrary`, `verifyCodeReview`, `verifyAIProviders`), zero `pageerror` / console errors, and screenshot output in `.test-artifacts/`.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** `dist/client` is built and Rust server binary is compiled, **When** running `npm run rust:browser:test`, **Then** headless Chromium tests complete end-to-end with `EXIT=0` and zero console/page errors.
  - **DoD:** `npm run rust:browser:test` & `npm run web:test` execute cleanly on Windows without requiring Electron.

- [ ] **`QA-TECH-02` `[P1]` Add Automated Visual & WCAG 2.2 AA Accessibility Gate (`axe-core` + `playwright-core`)**
  - **Dependencies:** `QA-TECH-01`, `DES-TECH-04`
  - **Target Files:** New `tests/rust/a11y-smoke.cjs` (or integrated into Playwright browser runner), [`package.json`](../../package.json)
  - **Technical Scope:**
    - Run `axe-core` through `playwright-core` (`resolveAxeAnalyzer` in `tests/rust/browser-lib.cjs`; there is no `@axe-core/playwright` dependency) across all primary & Library routes (`/login`, `/`, `/investigate`, `/chat`, `/workspace`, `/library`, the MCP runner dialog, the populated `/code-review` demo, `/board`, `/activity`, `/databases`, `/konga`, `/openshift`, `/confluent`, `/settings`) at three viewports (`375x812`, `768x1024`, `1440x960`) in both **Light** and **Dark** themes.
    - Verify keyboard-only navigation (sidebar groups, modal focus trap/restore, composer popovers) and check zero horizontal page overflow (`document.documentElement.scrollWidth <= window.innerWidth`).
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** the Playwright suite scans all routes at `375px`, `768px`, and `1440px`, **When** evaluated by axe-core, **Then** `0` `critical` or `serious` WCAG 2.2 AA violations are reported.
  - **DoD:** A11y gate script outputs JSON summary in `.test-artifacts/` and fails `npm run web:test` on any `critical`/`serious` regression.
  - **Status (checked on `main` @ `423abd5`):**
    - Done: axe scan of `/login` plus 14 routes at 3 viewports in light and dark (90 scans, 0 critical, 0 serious, 0 overflow) with a JSON summary at `.test-artifacts/a11y-summary.json`.
    - Done: keyboard checks in `tests/rust/a11y-smoke.cjs`. Sidebar Tab order, composer focus, and for `Dialog` (Add provider), `ConfirmDialog` (Delete snippet) and the Conversations popup: 14 Tab and 14 Shift+Tab presses never reach page content outside the dialog, and closing with the keyboard returns focus to the opener.
    - **Open:** `ConfirmDialog` Cancel by keyboard leaves focus on `body` instead of the Delete button. The check is recorded as `knownIssue` in the summary and does not fail the gate. Fix the focus restore in `src/components/ConfirmDialog.tsx` / `Dialog.tsx`, then remove the `knownIssue` flag and tick this box.
    - **Open:** no CI workflow exists (the repo has no `.github/`). "Fails `npm run web:test`" holds only on a developer machine. Add a CI job that runs `npm run web:test`.
    - Running it needs a built Rust server (`MULTIPLEXITY_SMOKE_SERVER` or `rust/target/debug/multiplexity-server`) and Chrome, Edge or Playwright Chromium (`PLAYWRIGHT_CHANNEL=chrome`).

---

## Phase 1 — Security, Contract & Release Smoke Expansion

- [x] **`QA-TECH-03` `[P1]` Extend `tests/rust/smoke.cjs` for Multi-User AI BOLA, Work Board, MCP HITL & Policy Guardrails**
  - **Dependencies:** `BE-TECH-01`, `BE-TECH-02`, `FE-TECH-01`
  - **Target Files:** [`tests/rust/smoke.cjs`](../../tests/rust/smoke.cjs)
  - **Technical Scope:**
    - Add live HTTP assertions covering:
      1. Multi-user isolation: Account B cannot read/use Account A's `ai_connections` (`BE-TECH-01`), `board_cards`, or `ai_provider_profiles`.
      2. Org custom redaction parity on `POST /api/cases/{id}/evidence`, `POST /api/cases/{id}/ci-run`, and `POST /api/cases/{id}/jira-drafts` (`BE-TECH-02`).
      3. `POST /api/mcp/{id}/call` rejects missing `confirmed: true` with `428`, rejects unprobed tool names with `400`, rejects tools lacking clear read-only metadata with `403`, and returns `redact_for_user` output when confirmed (`#24`).
      4. Support `CARGO_TARGET_DIR` / `MULTIPLEXITY_SMOKE_SERVER` cleanly in `npm run rust:smoke` fallback messaging when `rust/target/debug/multiplexity-server.exe` is file-locked on Windows.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** isolated temp `MULTIPLEXITY_DATA_DIR`, **When** `node tests/rust/smoke.cjs` executes, **Then** all security/BOLA/HITL assertions pass with `RUST_HTTP_SOCKET_SMOKE_OK` (`EXIT=0`).
  - **DoD:** Verified against newly compiled Rust binary after every BE slice lands.

- [x] **`QA-TECH-04` `[P1]` Add Contract & Resilience Tests for Checkmarx (`#22`), Confluent (`#23`), Jira/SCM (`#21`) & PG Schemas (`BE-TECH-06`)**
  - **Dependencies:** `BE-TECH-03`, `BE-TECH-04`, `BE-TECH-05`, `BE-TECH-06`, `FE-TECH-02`, `FE-TECH-03`
  - **Target Files:** [`rust/app/src/pilot/tests.rs`](../../rust/app/src/pilot/tests.rs), [`tests/rust/smoke.cjs`](../../tests/rust/smoke.cjs), [`tests/unit/`](../../tests/unit)
  - **Technical Scope:**
    - Build local Axum mock fixtures testing:
      - Checkmarx One & CxSAST pagination bounds, 401/403 permission denial, 2 MB payload truncation, SCA lockfile match/mismatch, and SARIF `dedup_key` deduplication.
      - Confluent Topics + Lag + Schema Registry happy path AND partial failure (Topics `200` + Schema Registry `403`), verifying zero payload consumption endpoints called.
      - Jira issue read + Bitbucket/GHES intake with TLS failure & secret scrubbing verification.
      - PostgreSQL non-`public` schema introspection + UI rendering tests.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** mock Checkmarx, Confluent, and Jira instances return error/partial/paginated responses, **When** `cargo test` and Vitest execute, **Then** status badges, partial errors, and redaction invariants match [`api-contract.md`](api-contract.md) 100%.
  - **DoD:** Zero regressions in `cargo test` (`53+` passing) and `vitest` (`34+` files passing).

- [ ] **`QA-TECH-05` `[P1]` Rebuild & Verify Release Tauri Desktop Bundle (`multiplexity-desktop.exe`)**
  - **Dependencies:** `BE-TECH-01`..`BE-TECH-06`, `FE-TECH-01`..`FE-TECH-05`
  - **Target Files:** [`scripts/rust-desktop.cjs`](../../scripts/rust-desktop.cjs), [`tests/rust/desktop-smoke.cjs`](../../tests/rust/desktop-smoke.cjs), [`tests/rust/smoke.cjs`](../../tests/rust/smoke.cjs)
  - **Technical Scope:**
    - Ensure release frontend staging (`scripts/rust-stage-frontend.cjs`) packages latest Vite assets including `/board`, `/confluent`, MCP runner, and updated `ChatComposer`.
    - On Windows, run `npm run desktop:build` followed by `npm run desktop:smoke` for the candidate commit (non-`--debug` release executable verification) verifying `/login`, Library, Code Review, AI Provider onboarding, and Work Board navigation inside WebView2.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** release binary `rust/target/release/multiplexity-desktop.exe` built from current HEAD, **When** `npm run desktop:smoke` runs, **Then** `TAURI_RUST_DESKTOP_SMOKE_OK` passes with `EXIT=0`.
  - **DoD:** Artifact timestamp matches release commit; `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` = `0`.

- [ ] **`QA-TECH-06` `[P2]` Pilot Staging UAT Sign-Off Checklist (On-Prem Real Connectivity)**
  - **Dependencies:** `QA-TECH-01`..`QA-TECH-05` + Pilot tenant access and the [enterprise integration checklist](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/enterprise-integration-research.md)
  - **Target:** Record the release evidence in [Pilot sign-off](#pilot-sign-off).
  - **Technical Scope:**
    - Execute manual/hybrid verification against authorized staging instances:
      1. OpenShift cluster with Enterprise CA PEM (`insecureTls = false`) -> Pod Logs -> `Evidence Case` -> AI Send Preview -> `rollout-restart` non-prod (`OperationReceipt` in `/activity`).
      2. SSH VM key/passphrase auth + PostgreSQL non-`public` schema read-only query.
      3. Checkmarx / Bamboo / SonarQube / Jira / Bitbucket DC / Confluent read-only connectivity under office VPN/proxy.
      4. MCP Streamable HTTP internal tool call with HITL confirmation & redacted output.
  - **Acceptance Criteria (Given / When / Then):**
    - **Given** all automated gates + 4 staging pilot scenarios complete without severity `S0`/`S1`/`S2` defects, **When** QA records the signed staging evidence, **Then** release gate transitions from `CONDITIONAL GO` to `GO`.
  - **DoD:** Signed UAT table with baseline pilot diagnosis time metrics captured.

### Pilot sign-off

Status: **Pending staging execution**. Record the candidate commit, Windows release smoke status, approved tenant and service, scenario results, diagnosis-time baseline, and reviewer sign-off here.

## Phase 2 — Chat Workspace Tabs

- [X] **`QA-TECH-07` `[P1]` Verify workspace tab lifecycle and tool boundaries**
  - **Dependencies** — `FE-TECH-07` for the layout gate, then the tool-specific FE and BE tasks for phased release.
  - **Technical Scope** — Exercise hide/show, New tab, switch, close, full/split/compact, keyboard and focus return, separate conversation scopes, draft retention and stale-result handling. For enabled tools, verify explicit send/share/connect behavior and access control.
  - **Acceptance Criteria (Given / When / Then)** — **Given** a streaming Chat and an unsent draft, **When** the workspace layout changes, **Then** the stream and draft remain usable and the correct tool stays selected. Given a failed tool request, the launcher and Chat remain usable.
  - **DoD** — Record light/dark and compact browser evidence, pass existing Chat/Codex checks and add scoped integration tests for every newly enabled backend tool.
  - **Evidence** — The focused crosscheck passed 15 frontend tests and 69 Rust tests. [Cross-phase verification](chat-workspace-tabs.md#10-cross-phase-verification) records the full suite, browser fixtures, accessibility results, and outstanding live checks.

## Open-task check (`main` @ `423abd5`)

Every unchecked box under `docs/technical/` was reviewed and none is already done. `QA-TECH-02` (reopened above), `QA-TECH-05` (needs a Windows release build and `npm run desktop:smoke`, which no automated run here covers), `QA-TECH-06` (needs the staging tenant), the Agent Chat "Live check" in [agent-chat-panel.md](agent-chat-panel.md), and the two live checks in [chat-workspace-tabs.md](chat-workspace-tabs.md#10-cross-phase-verification) stay open.
