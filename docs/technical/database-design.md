# Database Design & Data Lifecycle — Multiplexity (`0.3.0`)

> **Storage Engine:** SQLite 3 (WAL mode, `PRAGMA foreign_keys = ON`) + AES-256-GCM field-level encryption (master key in Windows Credential Manager via `keyring-id`)  
> **Primary Sources:** [`rust/app/src/schema.sql`](../../rust/app/src/schema.sql), [`rust/app/src/store.rs`](../../rust/app/src/store.rs), [`rust/app/src/databases.rs`](../../rust/app/src/databases.rs)

---

## 1. Entity-Relationship Diagram (SQLite Domain Model)

```mermaid
erDiagram
    users ||--o{ rust_sessions : owns
    users ||--o{ vms : owns
    users ||--o{ database_connections : owns
    users ||--o{ kong_connections : owns
    users ||--o{ openshift_clusters : owns
    users ||--o{ snippets : owns
    users ||--o{ ui_preferences : configures
    users ||--o{ ai_projects : owns
    users ||--o{ ai_conversations : owns
    users ||--o{ artifact_versions : saves
    users ||--|| user_policies : enforces
    users ||--o{ pilot_connectors : configures
    users ||--o{ mcp_servers : registers
    users ||--o{ evidence_cases : investigates
    users ||--o{ operation_receipts : audits
    users ||--o{ ai_provider_profiles : owns
    users ||--o{ board_roles : defines
    users ||--o{ boards : manages
    users ||--o{ notifications : receives
    users ||--o{ notification_prefs : configures
    users ||--o| notification_settings : configures

    vms ||--o| vm_status : tracks
    vms ||--o{ database_connections : tunnels
    database_connections ||--o{ query_history : logs
    ai_conversations ||--o{ ai_chat_messages : contains
    evidence_cases ||--o{ evidence_items : collects
    evidence_cases ||--o{ jira_drafts : produces
    boards ||--o{ board_stages : orders
    board_roles ||--o{ board_stages : assigns
    boards ||--o{ board_cards : contains
    board_stages ||--o{ board_cards : holds
    board_cards ||--o{ board_card_runs : executes
```

---

## 2. Table Ownership, Constraints & Encryption Controls

### A. Core Auth, Secrets & User Workspace

| Table | PK & Scoping | Encrypted / Sensitive Fields | Constraints / Invariants | Source Reference |
| :--- | :--- | :--- | :--- | :--- |
| `users` | `id`, `username UNIQUE` | `password_hash` (bcrypt cost 12) | `auth_version` added via migration (`0`) | [`schema.sql`](../../rust/app/src/schema.sql), [`store.rs`](../../rust/app/src/store.rs) |
| `rust_sessions` | `token_hash` (SHA-256), `user_id` FK | Session token never stored in plaintext | `expires`, `INDEX rust_session_expiry(expires)` | [`store.rs`](../../rust/app/src/store.rs) |
| `snippets` | `id`, `user_id` | `ciphertext`, `iv`, `auth_tag` (AES-256-GCM) | `kind IN ('credential','path','script')` | [`schema.sql`](../../rust/app/src/schema.sql) |
| `ui_preferences` | `(user_id, scope)` | `value` JSON | `core.rs` allowlists known scopes (`vm-cards`, `service-cards:*`, `infra-nav`) | [`schema.sql`](../../rust/app/src/schema.sql), [`core.rs`](../../rust/app/src/core.rs) |
| `artifact_versions` | `id`, `user_id` | `content`, `hash` | `INDEX (user_id, name, created_at)` | [`schema.sql`](../../rust/app/src/schema.sql) |
| `ai_side_chats` | `parent_id` PK, unique `child_id`, `user_id` | `excerpt` redacted before storage | One child per parent. Both IDs reference `ai_conversations` with `ON DELETE CASCADE`. The parent deletion handler also deletes the child and both transcripts in one transaction. | [SQLite schema](../../rust/app/src/schema.sql), [create and ownership checks](../../rust/app/src/ai/side_chat.rs), [parent deletion handler](../../rust/app/src/ai.rs) |

### B. Infrastructure & Connections

| Table | PK & Scoping | Encrypted / Sensitive Fields | Constraints / Notes | Source Reference |
| :--- | :--- | :--- | :--- | :--- |
| `vms` | `id`, `user_id` (migrated) | `encrypted_password`, `private_key_encrypted`, `passphrase_encrypted` (+ IV/tag) | `auth_type` default `'password'`; `environment TEXT NOT NULL DEFAULT ''` is the policy source for the prod guard (empty = blocked, label is advisory, changes logged as `env_relabel`); TOFU SHA-256 host keys stored in separate file/table flow | [`schema.sql`](../../rust/app/src/schema.sql), [`store.rs`](../../rust/app/src/store.rs) |
| `database_connections` | `id`, `user_id` (migrated) | `encrypted_password` (+ IV/tag) | `db_type IN ('mysql','postgresql','mariadb')`, `ssl_mode` migrated; `read_only INTEGER NOT NULL DEFAULT 1` (existing rows migrate read-only) and `environment TEXT NOT NULL DEFAULT ''`; writes need `read_only=0` and a non-prod environment | [`schema.sql`](../../rust/app/src/schema.sql), [`store.rs`](../../rust/app/src/store.rs) |
| `query_history` | `id`, `connection_id` FK | `query_text` (redacted before insert) | `status IN ('success','error')`, `INDEX idx_query_history_connection(connection_id, executed_at DESC)` | [`schema.sql`](../../rust/app/src/schema.sql) |
| `openshift_clusters` | `id`, `user_id` | `token_encrypted` (+ IV/tag), `ca_pem` | `auth_type IN ('oauth_password','token')`, `insecure_tls` default `1` in legacy DDL (API defaults `false`); `environment TEXT NOT NULL DEFAULT ''` (empty = mutations and pod exec blocked) | [`schema.sql`](../../rust/app/src/schema.sql), [`store.rs`](../../rust/app/src/store.rs) |
| `kong_connections` | `user_id` PK | `token_encrypted` (+ IV/tag) | One record per user; `environment TEXT NOT NULL DEFAULT ''` (empty = mutations blocked) | [`schema.sql`](../../rust/app/src/schema.sql) |

### C. Pilot Investigation, Policy, MCP & Work Board

| Table | PK & Scoping | Constraints & Indexes | Runtime Notes | Source Reference |
| :--- | :--- | :--- | :--- | :--- |
| `evidence_cases` | `id`, `user_id` | `INDEX (user_id, updated_at DESC)` | Complete | [`store.rs`](../../rust/app/src/store.rs) |
| `evidence_items` | `id`, `case_id` FK, `user_id` | `source_type IN ('openshift_log','sarif','ci_run','note')`, `INDEX (case_id, user_id, created_at DESC)` | Content, source fields, and structured metadata are redacted before new writes. Reads filter previously stored text using the account’s current policy. Checkmarx and SARIF use canonical dedup keys. | [`store.rs`](../../rust/app/src/store.rs) |
| `pilot_connectors` | `id`, `user_id` | `kind IN ('bamboo','sonarqube','jira','bitbucket','ghes','checkmarx','confluent')`, `ghes_ca_pem` | `config_json` holds connector edition and optional endpoint metadata. | [`store.rs`](../../rust/app/src/store.rs) |
| `mcp_servers` | `id`, `user_id` | `transport IN ('stdio','http')`, `ca_pem`, `tools_json` | HTTP is the default. Local stdio requires explicit enablement and an allowlisted executable. Tool calls require a unique read-only declaration. | [`store.rs`](../../rust/app/src/store.rs) |
| `user_policies` | `user_id` PK | `allowed_nonprod_envs`, `custom_redaction_patterns`, `max_ai_payload_chars`, `allowed_test_commands` | `allowed_repo_roots` optionally restricts Git checkouts. | [`store.rs`](../../rust/app/src/store.rs) |
| `jira_drafts` | `id`, `case_id` FK, `user_id` | `idempotency_key`, `status`, `issue_key` | Complete | [`store.rs`](../../rust/app/src/store.rs) |
| `operation_receipts` | `id`, `user_id` | `status IN ('success','denied','timeout','unknown')`, `INDEX (user_id, created_at DESC)` | `cluster_label` = stored target label, `namespace_name` = real namespace only, `environment` = stored env; `action_type` also covers `ocp_exec`, `db_write`, `db_query`, `mcp_call`, `env_relabel`. Add index on `(user_id, environment, status, created_at DESC)` if activity volume grows | [`store.rs`](../../rust/app/src/store.rs) |
| `ai_provider_profiles`, `board_roles`, `boards`, `board_stages`, `board_cards`, `board_card_runs` | `user_id` scoped | `UNIQUE(board_id, issue_key)`, `priority IN ('low','medium','high','urgent')`, run `status` CHECK constraint | Complete in `store.rs` | [`store.rs`](../../rust/app/src/store.rs) |
| `notifications` | `seq` AUTOINCREMENT (ordering and `Last-Event-ID`), `id` uuid UNIQUE, `user_id` FK `ON DELETE CASCADE` | `category IN ('ops','guard','agent','board','job','connection','system')`, `severity IN ('info','success','warning','critical')`, `INDEX (user_id, seq DESC)`, `INDEX (user_id, read_at)`, partial `UNIQUE (user_id, dedupe_key) WHERE dedupe_key <> '' AND done_at IS NULL` | Title and body are redacted before insert. `dedupe_key`, `group_key` and `occurrences` drive dedupe (see "Notification dedupe and merge" below); an empty `dedupe_key` always inserts. Created by `notifications/schema.sql` (idempotent `CREATE ... IF NOT EXISTS`, run from `store.rs`). | [`schema.sql`](../../rust/app/src/notifications/schema.sql) |
| `notification_prefs`, `notification_settings` | `(user_id, category)` and `user_id` | `min_severity` and `os_content_level` CHECK constraints; `os` defaults to `0` | Created in Phase 1a, read and written from Phase 2. Until then `GET /api/notifications/prefs` returns fixed defaults. | [`schema.sql`](../../rust/app/src/notifications/schema.sql) |
| `ai_connections_v2` and `ai_settings_v2` | `(user_id, provider)` and `user_id` respectively | Runtime reads are account-scoped. | Legacy rows are copied only for a workspace with one account. | [Migration and schema](../../rust/app/src/store.rs) |

---

### Notification dedupe and merge (`NOTIF-4A`)

- A publish with a non-empty `dedupe_key` merges into the open row with the same `(user_id, dedupe_key)`. Open means `done_at IS NULL`; the row may be unread or read. Rows of other users never match.
- A merge sets a fresh `seq` (above every existing `seq`), adds 1 to `occurrences`, sets `updated_at` and clears `read_at`. The new `seq` is what lets the SSE stream, `Last-Event-ID` replay and the list cursor deliver the row again. Title, body and severity keep the first occurrence's values.
- A row with `done_at` set is never reopened. The next publish with the same key inserts a new row.
- If an insert loses a race on `notifications_dedupe_idx`, `publish()` looks the row up again and merges. It is not an error.
- Key convention: `{category}:{event_type}:{source_id}`, for example `connection:vm.offline:<vmId>`. Only connection events set a key (Phase 4c). Receipts, agent and board events keep the empty key.
- Marking a done row not done while another open row has the same key violates the unique index. This is outside Phase 4a.

## 3. Schema and query behavior

### Migration 1 — `ai_connections` User Isolation (`BE-TECH-01`)

The store creates `ai_connections_v2` and `ai_settings_v2`. A workspace with exactly one existing account receives the legacy settings and connections during migration. With multiple accounts, the application requires each account to configure its own credentials. Runtime queries use the scoped tables.

### Migration 2 — Connector Extension Metadata (`BE-TECH-03`, `BE-TECH-04`)

`pilot_connectors.config_json` defaults to an empty object. Checkmarx uses `edition`, `projectId`, `authFlow`, and `iamTokenUrl`. Confluent uses `mode`, `clusterId`, `schemaRegistryUrl`, and `consoleUrl`.

### PostgreSQL non-public schema introspection (`BE-TECH-06`)

[Table and column lookup](../../rust/app/src/databases.rs) supports explicit schema filtering and returns the table's schema. A column lookup with an unqualified table and no schema parameter defaults to `public`.
