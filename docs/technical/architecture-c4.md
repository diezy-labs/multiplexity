# Architecture, C4 Diagrams, ADRs & Threat Model — Multiplexity (`0.3.0`)

> **Owner Role:** Technical Lead / Software Architect  
> **Source PRD & Backlog:** [`docs/product/local-first-roadmap.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/local-first-roadmap.md), [`docs/product/tickets.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/tickets.md) (`#1`–`#24`), [`docs/product/plugin-and-toolbox-research.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/plugin-and-toolbox-research.md), [`docs/product/enterprise-integration-research.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/enterprise-integration-research.md), [`docs/product/ai-provider-research.md`](https://github.com/diezy-labs/multiplexity/blob/3fd0f20d05315976346e63d2e613a92f89ef1b8a/docs/product/ai-provider-research.md)
> **Codebase Baseline Verified:** `feat/work-board` @ `cc3032d` (`Vite + React 18 + Axum Rust 1.97+ + SQLite WAL + Tauri v2`)

---

## 1. C4 Model Architecture Diagrams

### Level 1 — System Context

```mermaid
flowchart LR
    Dev(["Developer / On-Prem SRE<br/>(Web Browser or Tauri Desktop)"])
    Multiplexity["Multiplexity Workbench (0.3.0)<br/>Local-first Investigation, Chat,<br/>Workspace, Infra, Work Board, Activity"]

    SSH[("On-Prem Linux VMs<br/>SSH2 / PTY / Systemd")]
    DBs[("MySQL / MariaDB / PostgreSQL<br/>(Direct or SSH Tunnel)")]
    OCP["OpenShift / Kubernetes<br/>(REST API & Pod Exec WS)"]
    Kong["Kong Admin API<br/>(HTTP/HTTPS)"]
    EntCI["Enterprise Delivery & Quality<br/>Jira DC, Bitbucket DC, GHES,<br/>Bamboo DC, SonarQube, Checkmarx, Confluent"]
    MCP["Internal MCP Servers<br/>(Streamable HTTP / Optional stdio)"]
    AI["Approved AI Providers & CLIs<br/>(OpenAI, Anthropic, Gemini, Ollama,<br/>OpenRouter/Groq/xAI, Codex, Claude, Kiro, Agy)"]
    Git["Local Git Checkout & Worktrees"]
    WinCred["OS Keyring<br/>(Windows Credential Manager)"]

    Dev -->|"HTTPS/HTTP Loopback + WebView2"| Multiplexity
    Multiplexity -->|"SSH2 TOFU Host Key Pinning"| SSH
    Multiplexity -->|"sqlx + SSL Mode"| DBs
    Multiplexity -->|"HTTPS + Enterprise CA PEM"| OCP
    Multiplexity -->|"HTTPS + Token"| Kong
    Multiplexity -->|"HTTPS Read-Only + PAT/Bearer/Basic"| EntCI
    Multiplexity -->|"JSON-RPC 2.0 (2025-11-25) + HITL"| MCP
    Multiplexity -->|"Redacted HTTPS / Subprocess CLI"| AI
    Multiplexity -->|"git worktree + git apply --check"| Git
    Multiplexity -->|"Master Key (keyring-id ref)"| WinCred
```

### Level 2 — Container Architecture & Trust Boundaries

```mermaid
flowchart TB
    subgraph Host["Developer Workstation (Windows / Localhost Loopback Only)"]
        subgraph WebSurface["Presentation Layer (React 18 + Vite 8)"]
            SPA["React SPA<br/>Routes: /, /investigate, /chat, /workspace,<br/>/library, /code-review, /board, /activity,<br/>/databases, /konga, /openshift, /confluent, /settings"]
        end

        subgraph DesktopHost["Tauri v2 Host (src-tauri/src/main.rs)"]
            WebView["WebView2 Shell<br/>capabilities: [] (Zero FS/Shell IPC)<br/>on_navigation locked to loopback origin<br/>on_new_window IP/scheme allowlist"]
        end

        subgraph Backend["Shared Rust Backend (rust/app — Axum + Socketioxide)"]
            API["HTTP / REST / SSE / Socket.IO API<br/>127.0.0.1:PORT | Host+Origin Check<br/>CSP strict | HttpOnly SameSite=Lax | CSRF<br/>DefaultBodyLimit: 12 MB"]
            Auth["auth.rs — Bcrypt + SHA-256 Sessions<br/>Rate Limit (20/900s) | Hello 410"]
            Store["store.rs — SQLite WAL + AES-256-GCM<br/>(data_dir symlink guard + keyring-id)"]
        end

        SQLite[("SQLite WAL<br/>multiplexity.db")]
        AgentWS[("Isolated Files<br/>agent-workspace/&lt;account-hash&gt;/")]
        GitWT[("Local Git Repos &amp;<br/>Temporary Linked Worktrees")]
    end

    WebView -->|"Loopback HTTP + WS"| API
    SPA -->|"/api/* &amp; /api/socketio"| API
    API --> Auth
    API --> Store
    Store --> SQLite
    API --> AgentWS
    API --> GitWT
```

### Level 3 — Rust Backend Internal Components (`rust/app/src/`)

```mermaid
flowchart LR
    Lib["lib.rs<br/>Router merge, check_origin, require_user, body_limited, tls_client"]
    Core["core.rs<br/>/api/account, /api/preferences,<br/>/api/appearance, /api/snippets,<br/>/api/artifacts, /api/external/open"]
    AI["ai.rs + ai/*<br/>settings, probe, provider, cli,<br/>process, history, context"]
    Machines["machines.rs + sockets.rs<br/>SSH2 resources/files/logs,<br/>PTY Socket.IO, TOFU pinning"]
    Databases["databases.rs + tunnel.rs<br/>MySQL/PG sqlx pool,<br/>SSH tunnel, query history, CSV"]
    Integrations["integrations.rs<br/>valid_url anti-SSRF, Konga Admin,<br/>OpenShift REST/Pods/Events/Exec WS"]
    Pilot["pilot/*<br/>cases (Evidence/SARIF/preview),<br/>connectors, ops + policies,<br/>git_apply (WorktreeGuard), mcp"]
    SCM["scm/*<br/>GHES &amp; Bitbucket DC client,<br/>PR queue/diff, review_ai"]
    Board["board/*<br/>Kanban boards/stages/roles/cards,<br/>runner + worktree isolation,<br/>ai_provider_profiles"]
    Library["library/*<br/>Apps visibility &amp; skills catalog"]

    Lib --> Core & AI & Machines & Databases & Integrations & Pilot & SCM & Board & Library
    Board -->|"complete_with_connection / cancel_scope"| AI
    Board -->|"validate_repo_root"| Pilot
    Pilot -->|"ocp_action / valid_url / tls_client"| Integrations
    Pilot -->|"base_url / probe / tls_client"| SCM
    AI -->|"redact_for_user / max_ai_payload_chars"| Pilot
```

---

## 2. Dynamic Flows (Critical Execution Paths)

### A. Evidence → Redacted Preview → AI Chat → Worktree Patch Verification

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Developer
    participant Inv as Investigate / AIAnalyzeModal
    participant Cases as pilot/cases.rs + policies.rs
    participant AI as ai.rs / ai/provider.rs
    participant WS as Workspace (pilot/git_apply.rs)

    Dev->>Inv: Save OpenShift/CI/SARIF evidence
    Inv->>Cases: POST /api/cases/{id}/evidence (or /import-sarif, /ci-run)
    Cases->>Cases: redact_for_user(default + customRegex) + dedup
    Cases-->>Inv: EvidenceItem stored (redacted/clean)

    Dev->>Inv: Select evidence + click "Preview & Analisis"
    Inv->>Cases: POST /api/ai/preview
    Cases->>Cases: redactor(user_id) + maxAiPayloadChars truncation
    Cases-->>Inv: Redacted payload, provider, truncated flag
    Note over Dev,AI: Cancel aborts zero network calls to AI

    Dev->>Inv: Confirm Send
    Inv->>AI: POST /api/ai/chat (SSE) or /api/ai/analyze
    AI->>Cases: redact_for_user + clamp payload
    AI-->>Inv: Streaming diagnosis & proposed diff
    Dev->>WS: Open diff in /workspace -> Changes
    WS->>WS: POST /api/workspace/git/worktree-check
    Note over WS: WorktreeGuard (RAII Drop cleanup) + 60s async test timeout<br/>Rejects symlinks (120000), quoted/rename traversal, stale HEAD
    WS-->>Dev: Dry-run check + test result (no commit/push)
```

### B. Controlled Infrastructure Mutation & Human-in-the-Loop Policy Gate

All remote mutations go through one two-step contract in [`pilot/ops.rs`](../../rust/app/src/pilot/ops.rs): preview, then execute with the single-use `previewToken`. The old direct routes were removed. `POST/PATCH/DELETE /api/konga` and `POST /api/openshift` now answer 405 (only `GET`/`PUT` on `/api/konga` and `GET`/`PUT`/`DELETE` on `/api/openshift` remain, for connection settings). The VM git pull route is gone too; it is the `vm_git_pull` op type.

```mermaid
sequenceDiagram
    autonumber
    actor Op as Developer / SRE
    participant UI as Openshift / Konga / ServicesModal / FileEditorModal / Investigate
    participant Dialog as OpsPreviewDialog.tsx
    participant Ops as pilot/ops.rs + policies.rs
    participant Ext as Target Cluster / Kong / VM
    participant DB as SQLite (operation_receipts)

    Op->>UI: Restart / ConfigMap save / Kong mutate / service action / save file / git pull
    UI->>Ops: POST /api/ops/preview {opType, target, vmId or clusterId, ...}<br/>(Investigate: POST /api/cases/{id}/restart/preview with clusterId)
    Ops->>Ops: Read environment from the stored row (never from the client)
    alt Empty clusterId or vmId
        Ops-->>UI: 400 "<field> is required"
    else Environment empty, prod-like or not in the allowed list
        Ops-->>UI: 403 {error, reason} (no preview, no receipt)
        UI-->>Op: Show reason. Empty env: "Set Environment on the target"
    else Environment allowed
        Ops->>Ops: Store token for (user, opType, target, env, SHA-256 of request), TTL 300 s
        Ops-->>Dialog: previewToken + preview (environment, isProd=false, policyAllowed=true, impact)
        Op->>Dialog: Confirm Execute
        Dialog->>Ops: POST /api/ops/execute (or /restart/execute) + previewToken
        alt Environment denied again at execute time
            Ops->>DB: INSERT receipt status=denied
            Ops-->>Dialog: 403 {error, reason, status:"denied", receiptId}
        else Token missing, expired, reused, or request changed
            Ops-->>Dialog: 403 "A valid preview is required before execute." (no receipt)
        else Token valid (consumed, single use)
            Ops->>Ext: Real execution (client simulatedOutcome is ignored)
            Ops->>DB: INSERT receipt success | denied | timeout | unknown
            Ops-->>Dialog: {receipt, result, success}
        end
    end
```

Request-hash binding (`ops_request_hash`, `request_hash` in `ops.rs`): the token is bound to opType, target, vmId, clusterId, namespace, kind, method (uppercased; `kong_mutate` defaults to `PATCH`) and the key-sorted `payload`. Labels, summary and diff text are not part of the hash. Changing any bound field after the preview makes execute fail. The restart flow hashes caseId, clusterId, namespace, workload and kind.

Op types accepted by `/api/ops/*` (`OPS_TYPES`): `vm_service`, `vm_config`, `vm_git_pull`, `kong_mutate`, `ocp_rollout`, `ocp_configmap`. The restart preview and execute routes use the receipt type `rollout-restart`.

Two guarded paths do not use a preview token:

| Path | Guard | Receipt |
| :--- | :--- | :--- |
| Pod exec (Socket.IO, `integrations.rs`) | Same `env_denial` check on the cluster row when the session opens. The denial reason goes to the terminal. | `ocp_exec`: one `denied` receipt per refused open, one `success` receipt per opened session. Commands typed inside the session are not recorded. |
| Environment label change on a VM, cluster or Kong row (`log_env_change`) | None. The label is advisory because the same user can edit it. | `env_relabel` receipt with the old and new value. |

Other receipt types written outside this sequence: `db_write` and denied `db_query` ([database design](database-design.md)), and `mcp_call` (read-only marker).

---

## 3. Architecture Decision Records (ADRs)

| ID | Decision | Status | Drivers & Trade-offs | Target Reference |
| :--- | :--- | :--- | :--- | :--- |
| **ADR-001** | **Built-in Rust Adapters First + Read-Only MCP HTTP Second** | Accepted | Shared `reqwest` pool, Enterprise CA PEM, AES-256-GCM tokens, zero arbitrary WebView bundles (`capabilities: []`). Streamable HTTP is the default. The tool runner requires confirmation and probed read-only declarations. Upstream credentials enforce actual permissions. | [`mcp.rs`](../../rust/app/src/pilot/mcp.rs), [`connectors.rs`](../../rust/app/src/pilot/connectors.rs) |
| **ADR-002** | **Single Navigation Spine + Contextual Library Slots** | Accepted | Keeps sidebar predictable (`Terminal SSH`, `Investigate`, `Chat`, `Workspace`, `Library`, pinned tools, `Activity`, `Settings`). New apps like `Confluent`, `Code Review`, `Work Board` surface via `Library` toggles (`/library`) instead of permanent clutter. | [`DashboardLayout.tsx`](../../src/client/DashboardLayout.tsx), [`library.ts`](../../src/lib/library.ts) |
| **ADR-003** | **Worktree-Isolated Diff Validation Without Implicit Commit/Push** | Accepted | Protects developer checkout using `WorktreeGuard` RAII cleanup, 60s async command timeout, `120000` symlink rejection, and explicit `git apply --check`. Higher disk I/O per check traded for safety. | [`git_apply.rs`](../../rust/app/src/pilot/git_apply.rs) |
| **ADR-004** | **Per-User Scoped AI Profiles, Connections, and Settings** | Implemented | Board provider profiles and chat connections and settings use account scoping. Migration transfers legacy settings to an unambiguous account. | [`store.rs`](../../rust/app/src/store.rs), [`ai/settings.rs`](../../rust/app/src/ai/settings.rs) |

---

## 4. Security Threat Model (STRIDE Summary)

| Threat Category | Concrete Surface | Implemented Control (Verified) | Remaining Gap / Required Task |
| :--- | :--- | :--- | :--- |
| **Spoofing / Multi-User AuthZ** | `ai_settings` & `ai_connections` vs `board_cards` | Auth middleware `require_user`, constant-time CSRF, and `user_id` filters covering AI settings, cases, connectors, MCP, boards, and VMs. | Validate pilot account separation and profile migration. |
| **Tampering (Git / Diff / Receipt)** | `/api/workspace/git/*`, `/api/cases/{id}/restart/execute` | Isolated worktree checks and per-user `allowedRepoRoots` validation when configured. Non-production policy gates remote operational mutations. | Configure and verify the pilot checkout scope. |
| **Information Disclosure (AI / Logs / SSRF)** | AI previews, connector evidence, and MCP results | Outbound URL and DNS checks, account redaction on evidence text and structured metadata, and account-scoped evidence retrieval. | Verify pilot CA and egress rules and review retention for previously saved evidence. |
| **Elevation / Injection (MCP & LLM)** | MCP tools, Checkmarx/CI outputs, UI Markdown | The Library confirmation dialog calls the backend, which requires confirmation and a uniquely named, probed read-only tool. UI rendering uses the existing CSP and Tauri capabilities. | Verify upstream MCP read scopes on trusted servers. |
| **Denial of Service** | SQLite locks, large payloads, long test commands | `DefaultBodyLimit` 12 MB, `body_limited` 1–2 MB, 60s worktree test timeout, `MAX_CONCURRENT_BOARD_RUNS` check. | Checkmarx/Confluent multi-endpoint fetches must enforce bounded pagination & cumulative timeout (`BE-TECH-03`, `BE-TECH-04`). |
