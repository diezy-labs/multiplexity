# API Specification & Contract — Multiplexity (`0.3.0`)

> **Transport & Security Baseline (`rust/app/src/lib.rs`, `auth.rs`):**  
> - **Bind:** `127.0.0.1:PORT` loopback HTTP + Socket.IO (`/api/socketio`)  
> - **AuthN:** Cookie `HttpOnly; SameSite=Lax; Max-Age=28800`, strict `Host` & `Origin` middleware (`check_origin`), constant-time CSRF (`ct_eq`) on `/api/auth/*`, `DefaultBodyLimit` = `12 MB`.  
> - **Error Taxonomy (Current + RFC 9457 Target Alignment):**  
>   - Current Rust `AppError` returns `{"error": "<sanitized message>"}` with semantic HTTP status (`400`, `401`, `403`, `404`, `409`, `410`, `412`, `428`, `429`, `500`).  
>   - Evidence writes redact free-text content, source values, and structured metadata using the account policy. Case reads also filter text values in existing rows.
> - **Rule for New/Updated Endpoints (`BE-TECH-01..07`):** Preserve `"error"` string for backward compatibility while optionally adding RFC 9457 fields (`status`, `title`, `detail`, `code`) without leaking internal SQL/tokens.

---

## 1. Existing Implemented Endpoint Inventory (`rust/app/src/`)

| Domain | Router Module | Endpoints | Auth & Guardrails |
| :--- | :--- | :--- | :--- |
| **Auth & Health** | `auth.rs`, `lib.rs` | `GET /api/health`, `ANY /api/auth/{action}` (`session`, `login`, `setup`, `desktop-setup`, `signout`, `hello` -> `410`) | Rate limit `20/900s`, Hello blocked `410` |
| **Account, Prefs, Workspace** | `core.rs` | `GET/POST /api/account`, `GET/PUT /api/preferences`, `GET/PUT /api/appearance`, `GET/POST/DELETE /api/snippets`, `GET/POST /api/artifacts`, `POST /api/external/open` | `core.rs` scope allowlist, artifact symlink/path check, external URL IP/scheme guard |
| **AI Chat & Settings** | `ai.rs` | `GET/POST/PATCH/DELETE /api/ai/settings`, `POST /api/ai/detect\|probe\|connect`, `GET /api/ai/models`, `GET/POST/PATCH/DELETE /api/ai/projects`, `GET /api/ai/projects/folders`, `GET/POST/PATCH/DELETE /api/ai/conversations`, `POST /api/ai/conversations/fork`, `GET/POST/DELETE /api/ai/chat`, `POST /api/ai/chat/cancel`, `POST /api/ai/analyze`, `POST /api/ai/preview` | SSE streaming, `redact_for_user`, `Operation` lock; **Delta (`BE-TECH-01`):** add `user_id` scoping on `ai_connections`/`ai_settings` |
| **VMs & SSH** | `machines.rs`, `sockets.rs` | CRUD `/api/vms`, `/status`, `/resources`, `/services`, `/services/logs`, `/services/test-port`, `/services/git`, `/services/git-pull`, `/files/list\|read` (writes go through `POST /api/ops/execute`), `/projects`, `/logs/{project}`, `/logs/{project}/search\|{file}`; Socket.IO PTY | `user_id` scoped, TOFU SHA-256 host key pinning, optional key/passphrase auth |
| **Databases** | `databases.rs`, `tunnel.rs` | CRUD `/api/databases`, `/connect\|disconnect\|status`, `POST /query`, `GET /history`, `POST /export`, `GET /schema`, `GET /schema/{database}`, `GET /schema/{database}/{table}` | `BEGIN READ ONLY` toggle, `single_statement` guard, `1000` rows max; **Delta (`BE-TECH-06`):** non-`public` PG schemas |
| **Infra (Kong / OpenShift)** | `integrations.rs` | `GET/PUT/POST/PATCH/DELETE /api/konga`, `GET/PUT/POST/DELETE /api/openshift` (+ `entity=clusters\|events\|pods\|deployments\|configmaps\|services\|routes`), Pod Exec WS `ocp:exec:*` | `valid_url` SSRF check, default `insecureTls = false` |
| **SCM Review** | `scm/mod.rs` | `GET /api/scm/profile`, `POST /api/scm/resolve`, `GET /api/scm/queue`, `GET /api/scm/pulls/{owner}/{repo}/{number}/{section}`, `POST .../open\|workspace`, `POST /api/scm/review/preview\|analyze` | GHES + Bitbucket DC read-only + CA PEM |
| **Work Board** | `board/mod.rs` | `GET/POST /api/ai/profiles`, `DELETE /api/ai/profiles/{id}`, `GET/POST/PATCH/DELETE /api/board-roles`, `/api/boards`, `PUT /api/boards/{id}/stages`, `GET/POST /api/boards/{id}/cards`, `PATCH/DELETE /api/board-cards/{id}`, `POST /api/board-cards/{id}/transition\|run`, `POST /api/board-runs/{run_id}/approve\|cancel` | `user_id` scoped, stage delete `409`, `linkedCaseId` ownership check, isolated git worktree runs |
| **Pilot Ops, Git, Cases, Policies** | `pilot/mod.rs` | `/api/cases*`, `/api/ops/preview\|execute`, `/api/activity`, `/api/workspace/git/*`, `/api/connectors*`, `/api/policies`, `/api/mcp*` | `WorktreeGuard`, symlink `120000` rejection, `60s` timeout, non-prod policy check, SSRF `valid_url` |
| **Library & Skills** | `library/mod.rs` | `GET /api/library/apps`, `PATCH /api/library/apps/{id}`, `GET/PATCH /api/library/skill*` | Account-scoped app & skill visibility |

### Chat workspace tools

| Operation | Implemented request and response | Scope and errors |
| :--- | :--- | :--- |
| Changes summary | `GET /api/ai/conversations/{id}/changes` with optional `scope=staged` or `scope=unstaged` (default). Returns `revision`, `project`, `branch`, `head`, `files`, and `truncated`. | The server resolves the owned conversation's saved local project, requires local runtime eligibility, and checks the checkout against configured Git workspace roots. Up to 200 tracked files and a 4 MiB capture. An ineligible or disallowed checkout returns an error. |
| Changes patch page | The same `GET` takes `scope`, a zero-based `file` index from `files`, the summary's `revision`, and optional byte `offset`. Returns `revision`, `path`, a redacted `patch`, and nullable `nextOffset`. | Pages read up to 48 KiB from the captured patch. `409` signals a stale revision or clipped capture. `404` signals a missing or unavailable file patch. |
| Side chat | `GET /api/ai/conversations/{id}/side-chat` returns `parentTitle`, `conversation` (nullable), and `messages`, with `excerpt` when a child exists. `POST` idempotently creates the child and returns the same detail. It accepts `{}` or `{"excerpt":{"messageId":123,"text":"Selected text"}}`. | The parent must be an owned, unarchived primary conversation. The child inherits project and runtime. Any excerpt must match a parent message, is limited to 4,000 characters, and is redacted before storage. Send uses the child `conversationId` on `POST /api/ai/chat`. |
| Chat cancellation | `POST /api/ai/chat/cancel?conversation={id}` returns `success` and `cancelled`. | The caller's active turn must match the requested conversation. Cancelling a Side chat requires its ID. Untargeted legacy cancellation applies to primary turns. |
| Artifact preview | `GET /api/artifacts?name={name}&conversation={id}` reads the output. Add `download=1` to download it. | The output must be referenced in assistant metadata on the owned conversation. Existing workspace artifact requests may omit `conversation`. |
| Terminal SSH | The authenticated `/api/socketio` client sends `terminal:open` on Connect. The server emits `terminal:ready` after PTY setup. Input, output, and close use the existing terminal events. | The connection uses the caller's saved VM and the existing SSH host-key checks. The embedded client closes its session when the pane is hidden, switched away, or unmounted. |

Implementation and verification are recorded in the [Chat workspace tabs delivery document](chat-workspace-tabs.md#10-cross-phase-verification).

---

## 2. Contract-First Specifications for Open Backlog & Audit Deltas

### A. Checkmarx Connector & Lockfile Mapping (`#22` -> `BE-TECH-03`, `FE-TECH-03`)

Verified external upstream documentation ([`checkmarx.stoplight.io`](https://checkmarx.stoplight.io/docs/checkmarx-one-api-reference-guide/r7c7qx4hojho2-checkmarx-one-api-endpoints-summary) linked from `docs.checkmarx.com`):
- **Checkmarx One Regional AST URLs:** `https://ast.checkmarx.net` (US), `us.ast.checkmarx.net`, `eu.ast.checkmarx.net`, `eu-2.ast.checkmarx.net`, `deu.ast.checkmarx.net`, `anz.ast.checkmarx.net`, `ind.ast.checkmarx.net`, `sng.ast.checkmarx.net`, `mea.ast.checkmarx.net`, `gov-il.ast.checkmarx.net`.
- **Checkmarx One IAM Token Endpoint (OAuth Client Flow):** `POST {IAM_Base_URL}/auth/realms/{tenant_account_name}/protocol/openid-connect/token` (`us`/`eu`/`eu-2`/`deu`/`anz`/`ind`/`sng`/`mea.iam.checkmarx.net`).
- **Read-Only Upstream Paths:**
  - Scans: `GET /api/scans`, `GET /api/scans/{id}`
  - Results: `GET /api/results/?scan-id={id}&limit=100&offset=0`, `GET /api/sast-results`, `GET /api/scan-summary`
  - SCA Export (when needed): `POST /api/sca/export/requests` (`202` + `exportId`), `GET /api/sca/export/requests?exportId=...`, `GET /api/sca/export/requests/{exportId}/download`

#### `POST /api/connectors` (`kind: "checkmarx"`) Request Extension
```json
{
  "kind": "checkmarx",
  "label": "Checkmarx Prod AST",
  "baseUrl": "https://sng.ast.checkmarx.net",
  "authType": "bearer",
  "token": "<PAT or OAuth client_id:client_secret>",
  "caPem": "<optional PEM>",
  "insecureTls": false,
  "configJson": {
    "edition": "cxone",
    "projectId": "optional-project-uuid",
    "authFlow": "bearer",
    "iamTokenUrl": "https://sng.iam.checkmarx.net/auth/realms/<tenant>/protocol/openid-connect/token"
  }
}
```
- **Validation:** Reject unsupported `edition` (must be `"cxone" | "cxsast" | "sca"`), validate `baseUrl` & `iamTokenUrl` with SSRF guard (`valid_url` + DNS check), never execute `POST /api/scans` (strictly read-only).

#### `POST /api/cases/{caseId}/ci-run` (`kind: "checkmarx"`) Response Schema
```json
{
  "itemId": "uuid",
  "sourceUrl": "https://sng.ast.checkmarx.net/api/results/?scan-id=scan-123&limit=100&offset=0",
  "duplicatesSkipped": 2,
  "metadata": {
    "kind": "checkmarx",
    "edition": "cxone",
    "runKey": "scan-123",
    "commitSha": "9f86d08",
    "summary": { "critical": 0, "high": 2, "medium": 5, "low": 1 },
    "findings": [
      {
        "findingId": "cx-sca-1",
        "scanner": "sca",
        "severity": "high",
        "ruleId": "CVE-2021-23337",
        "ecosystem": "npm",
        "packageName": "lodash",
        "installedVersion": "4.17.20",
        "fixedVersion": "4.17.21",
        "lockfileMatch": "matched",
        "lockfilePath": "package-lock.json",
        "dedupKey": "sha256:...",
        "sarifMatchItemId": null
      }
    ]
  }
}
```

---

### B. Confluent Metadata Extension (`#23` -> `BE-TECH-04`, `FE-TECH-02`)

#### `POST /api/connectors` (`kind: "confluent"`) Extension
```json
{
  "kind": "confluent",
  "label": "Payments Kafka",
  "baseUrl": "https://pkc-xxxx.ap-southeast-1.aws.confluent.cloud",
  "authType": "basic",
  "token": "<api_key:api_secret or bearer>",
  "configJson": {
    "mode": "cloud",
    "clusterId": "lkc-12345",
    "schemaRegistryUrl": "https://psrc-xxxx.ap-southeast-1.aws.confluent.cloud",
    "consoleUrl": "https://confluent.cloud/environments/..."
  }
}
```

#### `GET /api/connectors/{id}/confluent-metadata` Response Schema
```json
{
  "connectorId": "uuid",
  "mode": "cloud",
  "readOnly": true,
  "topics": [
    { "name": "orders.created", "partitionsCount": 12 }
  ],
  "consumerGroups": [
    {
      "groupId": "billing-consumer",
      "state": "STABLE",
      "totalLag": 1420,
      "maxLag": 950
    }
  ],
  "schemas": [
    {
      "subject": "orders.created-value",
      "latestVersion": 4,
      "schemaType": "AVRO",
      "compatibility": "BACKWARD"
    }
  ],
  "partialErrors": {
    "topics": null,
    "consumerGroups": null,
    "schemas": "HTTP 403 from Schema Registry (topics and lag loaded cleanly)"
  }
}
```
- **Unavailable lag:** A missing or invalid group metric is returned as `null`. The endpoint reports `partialErrors.consumerGroups` and retains the group and available metadata.
- **Invariant:** Zero calls to `/consumers/*/records` or any message payload consumption API. Partial upstream failures populate `partialErrors.<section>` instead of failing the whole request if `topics` succeeds.

---

### C. MCP Read-Only Tool Execution Contract (`#24` -> `FE-TECH-01`, `BE-TECH-07`)

Verified external specification (`https://modelcontextprotocol.io/specification/2025-11-25/server/tools`):
- **Capabilities:** `initialize` + `notifications/initialized`, headers `Accept: application/json, text/event-stream`, `MCP-Protocol-Version: 2025-11-25`, `MCP-Session-Id`.
- **`tools/list` Pagination (`BE-TECH-07`):** Loop `params.cursor` -> `result.nextCursor` (bounded to max `10` pages / `200` tools) during `POST /api/mcp/{id}/probe`.
- **`POST /api/mcp/{id}/call` Request & Response (Existing in `mcp.rs:303` + Extension):**
```json
// Request
{
  "tool": "smoke_inspect",
  "arguments": { "service": "checkout", "env": "staging" },
  "confirmed": true
}

// Response 200 OK
{
  "tool": "smoke_inspect",
  "isError": false,
  "output": "<redact_for_user text content>",
  "structuredContent": null,
  "truncated": false,
  "readOnly": true
}
```
- **Read-only eligibility:** Listed tools expose an application-computed `readOnly` flag. Execution requires a uniquely named probed tool with `annotations.readOnlyHint: true` and no conflicting destructive hint. Re-probe existing servers to refresh annotations. The caller confirms that the configured server is trusted and its upstream credentials are read-only. The upstream server enforces those credentials.
- **Error Responses:**
  - `403 Forbidden` for a probed tool with missing, conflicting, or ambiguous read-only metadata.
  - `428 Precondition Required` if `confirmed !== true`.
  - `400 Bad Request` if `tool` is not in probed `tools_json`, server disabled, `transport != "http"` (unless opt-in `stdio`), or HTTP protocol error.
  - `200 OK` with `"isError": true` when the MCP server returns a tool-level error (`result.isError: true`), scrubbed via `redact_for_user`.

---

### D. Jira Read & SCM Investigation (`#21` -> `BE-TECH-05`, `FE-TECH-04`)

- `POST /api/connectors/{id}/jira/search` (`{"jql": "...", "issueKey": "PAY-412"}`):
  - Queries `{baseUrl}/rest/api/2/issue/{key}` (or `/rest/api/2/search` capped `maxResults <= 20`).
  - Returns normalized `{ issues: [{ key, summary, status, assignee, priority, updatedAt, url }] }`, sanitized & scrubbed via `redact_for_user`.
- `POST /api/cases/{caseId}/ci-run` (`kind: "bitbucket" | "ghes"`):
  - Returns parsed `{ prNumber, title, state, sourceBranch, targetBranch, commitSha, author, url }` inside `metadata` + readable redacted excerpt instead of raw JSON dump.

---

### E. PostgreSQL Multi-Schema Introspection (`BE-TECH-06`, `FE-TECH-05`)

- `GET /api/databases/{id}/schema/{database}?schema=<optional>`:
  - PostgreSQL returns `{ "tables": [{ "schema": "billing", "name": "invoices" }, ...] }` excluding `pg_catalog` and `information_schema` (`MySQL`/`MariaDB` continue returning schema/database-scoped tables cleanly with optional `"schema"` field).
- `GET /api/databases/{id}/schema/{database}/{table}?schema=<optional>`:
  - Uses explicit `table_schema = $1 AND table_name = $2` (defaulting to `'public'` when omitted for PG backward compatibility).
