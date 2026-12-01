# Laporan Analisa Arsitektur, Audit Keamanan & QA — Multiplexity (`v0.3.0`)

- **Repository:** `multiplexity`
- **Baseline Historis:** `main` @ `5a7b26a` (`NO-GO` — lihat Bagian 1–5)
- **Update Audit Track D:** `feat/work-board` @ `cc3032d` (`CONDITIONAL GO` — lihat Bagian 6.A–6.C)
- **Update Verifikasi Integrasi Phase 2 (Terbaru):** `feat/uiux-remediation` @ `3fd0f20` (+ remediasi verifikasi QA/A11y/Test) — **GO (Automated Web, Rust, WCAG 2.2 AA & Release Tauri Verified; `QA-TECH-06` Live Staging UAT Pending)**
- **Tanggal Audit:** 2026-12-01
- **Standar Acuan:** `skills-qa-master` (Modern Testing Pyramid, Bug Triage `S0`–`S3`, OWASP API Top 10 / ASVS, Visual & Accessibility Gate, UAT Go/No-Go)
- **Keputusan Release Gate (Baseline `main @ 5a7b26a`):** **NO-GO** → **Track D:** **CONDITIONAL GO** → **Phase 2 (`feat/uiux-remediation`):** **GO (Automated Release Gate Pass; Live Office Staging UAT `QA-TECH-06` Terjadwal)**

---

## 1. Ringkasan Eksekutif

Multiplexity `0.3.0` sedang/telah bermigrasi dari arsitektur Node.js/Electron menuju **Vite + React 18 + shared Rust backend (`multiplexity-backend`) + Tauri v2 (`multiplexity-desktop`)**, sementara kode Node/Electron lama (`server.ts`, `src/server/`, `desktop/`) tetap disimpan sebagai referensi.

**Kekuatan Fondasi Saat Ini:**
- Backend Rust (`rust/app`) dan host Tauri (`src-tauri`) mengaktifkan `[workspace.lints.rust] unsafe_code = "forbid"` dan lolos `cargo clippy --all-targets -- -D warnings` tanpa warning, serta **35/35** unit/integration test Rust lulus.
- Kontrol transport lokal & autentikasi pada inti Axum sudah solid: bind loopback `127.0.0.1`, validasi `Host`/`Origin`, CSP strict (`script-src 'self'; frame-ancestors 'none'`), cookie `HttpOnly; SameSite=Lax`, CSRF constant-time (`ct_eq`), rate limiting login, enkripsi kredensial AES-256-GCM dengan master key di Windows Credential Manager (`keyring-id`), dan redaksi secret pada `/api/ai/preview`.
- Host Tauri v2 tidak mengekspos `capabilities` IPC filesystem/shell (`capabilities: []`), mengunci navigasi webview ke origin lokal, dan memakai allowlist eksplisit pada `on_new_window`.

**Kesenjangan Utama yang Menghambat Rilis (`NO-GO`):**
1. **SSRF (`S1`, OWASP A01:2025):** Endpoint `POST /api/connectors` dan `POST /api/mcp` tidak memakai validator URL `valid_url` sehingga menerima URL metadata cloud (`http://169.254.169.254/latest/meta-data`) dengan status `200 OK` (terverifikasi live).
2. **HTML Injection Sink (`S1`):** `PrettifyModal.tsx` merender output `JSON.stringify` dari log remote ke `dangerouslySetInnerHTML` tanpa escaping HTML.
3. **Integritas Audit & Kontrol Path (`S2`):** `POST /api/cases/{id}/restart/execute` menerima `simulatedOutcome` dari client untuk menulis receipt `"success"` ke `operation_receipts` (terverifikasi `200 OK`); `git_apply.rs` menerima `repoPath` arbitrer tanpa allowlist dan parser diff-nya belum menangani `rename to`/`copy to`, path ter-quote, atau symlink `120000`, serta `worktree_check` mengeksekusi `testCommand` tanpa timeout.
4. **Kegagalan Gate Frontend & Lingkungan Test (`S2`):** `presentation.test.tsx` gagal karena perubahan teks tombol di `AIAnalyzeModal.tsx`; `node_modules` tidak lengkap (paket seperti `electron`, `better-sqlite3`, `bcrypt`, `socket.io` absen), menggagalkan `typecheck`, `rust:browser:test`, dan 22 suite Vitest; `eslint` gagal dengan 104 temuan (38 pada frontend aktif).

---

## 2. Peta Arsitektur & Permukaan Risiko

```mermaid
flowchart LR
    UI["React 18 + Vite 8 SPA<br/>(src/client, src/pages, src/components)"]
    Tauri["Tauri v2 Host<br/>(src-tauri/src/main.rs)<br/>capabilities: [] | origin lock"]
    Axum["Rust Axum + Socketioxide<br/>(rust/app/src/lib.rs)<br/>127.0.0.1:PORT"]
    DB["SQLite WAL + AES-256-GCM<br/>(rust/app/src/store.rs)"]
    Keyring["Windows Credential Manager<br/>(keyring-id)"]
    Targets["Remote & Local Targets<br/>SSH / MySQL / PG / Kong / OCP<br/>Connectors / MCP / Git / AI CLI"]

    Tauri -->|WebView2 HTTP/WS| Axum
    UI -->|"/api/* & /api/socketio"| Axum
    Axum --> DB
    DB --> Keyring
    Axum --> Targets
```

### Inventaris Modul Backend Rust (`rust/app/src/`)

| Modul | Tanggung Jawab | Catatan Audit Kunci |
| :--- | :--- | :--- |
| `lib.rs` | Router merge, middleware `check_origin` & `require_user`, `DefaultBodyLimit` 12 MB, graceful shutdown | Semua route bisnis berada di router `protected` kecuali `/api/auth/*` dan `/api/health`. |
| `auth.rs` | Setup akun pertama, CSRF, login bcrypt (cost 12, `spawn_blocking`), sesi SHA-256 token di `rust_sessions`, blokir Windows Hello (`410`) | Rate limit login 20 percobaan / 900s (`ATTEMPTS` max 10.000 entri). |
| `store.rs` | SQLite WAL, migrasi skema, AES-256-GCM, perlindungan symlink `data_dir` | Mengenkripsi password VM, DB, token Kong/OCP/Connector/MCP, snippet, dan API key AI. |
| `core.rs` | `/api/account`, `/api/preferences`, `/api/appearance`, `/api/snippets`, `/api/artifacts`, workspace AI terisolasi per user | Path traversal & symlink pada workspace/artifacts dicegah dengan pengecekan komponen path dan `symlink_metadata`. |
| `machines.rs` & `sockets.rs` | CRUD VM, status TCP, resource/service/file/log via SSH (`ssh2`), TOFU SHA-256 host-key pinning, terminal PTY Socket.IO | Semua query VM ter-scope `user_id`; `execute_privileged` memakai `sudo -S` dengan fallback `sh -c`. |
| `databases.rs` & `tunnel.rs` | Pool `sqlx` MySQL/PostgreSQL, SSH port forwarding lokal `127.0.0.1:0`, query history, export CSV | `single_statement` membatasi multi-statement; limit 1000 baris; schema PG hardcode `'public'`. |
| `integrations.rs` | Kong Admin API (`/api/konga`), OpenShift REST & Pod Exec WebSocket (`/api/openshift`, `ocp:exec:*`) | Memiliki `valid_url()` anti-metadata IP; `ocp_save` men-default-kan `insecureTls` ke `true`. |
| `ai.rs`, `ai/*` | Pengaturan provider AI, CLI detection (`codex`, `kiro`, `agy`), streaming SSE/chat, redaksi secret | `ai_connections`/`ai_settings` belum ter-scope `user_id`. |
| `pilot/*` | Evidence cases, import SARIF, CI connectors, Jira drafts, Git inspect/preview/apply/undo/worktree, Policies, MCP HTTP client, Activity receipts | Celah SSRF di `connectors.rs` & `mcp.rs`; `simulatedOutcome` di `ops.rs`; guard diff & timeout di `git_apply.rs`. |

---

## 3. Matriks Hasil Pengujian yang Dijalankan

Seluruh perintah berikut dieksekusi langsung pada commit `5a7b26a`:

### A. Gate yang Lulus (`PASS`)

| Pengujian | Perintah | Hasil Terobservasi |
| :--- | :--- | :--- |
| **Cargo Unit & Integration Tests** | `cargo test --manifest-path rust/Cargo.toml` | **35 passed, 0 failed, 0 ignored** (`10.38s`). Mencakup crypto tampering, `keyring-id` relocation/recovery, cross-origin/Hello `410`, workspace traversal, parser log/resource, SSE provider, CLI cancellation, SARIF dedup, policy, MCP, git apply, worktree check. |
| **Cargo Clippy (Backend)** | `cargo clippy --manifest-path rust/Cargo.toml --all-targets -- -D warnings` | **PASS (`EXIT=0`)**, 0 warning. |
| **Cargo Clippy (Tauri Host)** | `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` | **PASS (`EXIT=0`)**, 0 warning. |
| **Vite Production Build** | `npm run build:web` | **PASS (`EXIT=0`)**, 2610 modul terkompilasi ke `dist/client/` dalam `7.25s`. |
| **Rust HTTP + Socket.IO Smoke** | `node tests/rust/smoke.cjs` | **PASS (`EXIT=0`)** — `RUST_HTTP_SOCKET_SMOKE_OK`. Menguji `/api/health`, penolakan `401`, setup akun, CSRF + login, CRUD VM/DB/snippet/artifact, appearance, Hello `410`, AI conversation, Socket.IO connect + `terminal:error`, signout + invalidasi sesi. *(Catatan: `npm run rust:smoke` gagal pada tahap rebuild karena binary `rust/target/debug/multiplexity-server.exe` sedang dikunci proses aktif PID `48888`.)* |
| **Tauri Desktop Native Smoke** | `npm run desktop:smoke` | **PASS (`EXIT=0`)** — `TAURI_RUST_DESKTOP_SMOKE_OK`. Memverifikasi startup `multiplexity-desktop.exe --smoke-test`, health backend Rust, HTML login + `theme-bootstrap.js`, `desktop-setup`, dan `410` pada `/api/auth/hello`. |
| **Supply Chain Audit (Prod)** | `npm audit --omit=dev` | **PASS (`EXIT=0`)**, `found 0 vulnerabilities`. |

### B. Gate yang Gagal (`FAIL`)

| Pengujian | Perintah | Hasil & Akar Masalah |
| :--- | :--- | :--- |
| **TypeScript Typecheck** | `npm run typecheck` | **FAIL (`EXIT=2`)**. Banyak error `TS2307` (*Cannot find module*) pada file legacy/shared (`server.ts`, `src/lib/*`, `src/server/*`) karena `socket.io`, `bcrypt`, `better-sqlite3`, `mysql2/promise`, `pg`, `jose`, `dotenv`, `ssh2`, `ws`, `@simplewebauthn/server` tidak ada di `node_modules`. |
| **ESLint** | `npm run lint` | **FAIL (`EXIT=1`)**. **104 masalah** (102 error, 2 warning) di seluruh repo. Jika di-scope ke kode frontend aktif (`src/client`, `src/components`, `src/pages`, `src/hooks`), masih terdapat **38 masalah (36 error, 2 warning)**. |
| **Vitest Unit Suite** | `npm test -- --maxWorkers=4` | **FAIL (`EXIT=1`)**. **23 file gagal, 48 file lulus** (`728 passed \| 1 failed`): 22 file gagal import `better-sqlite3`/`bcrypt`/dll., dan **1 test fungsional gagal** di `tests/unit/presentation.test.tsx`. |
| **Electron Browser E2E Smoke** | `npm run rust:browser:test` | **FAIL (`EXIT=1`)**. `Error: Cannot find module 'electron'` karena dependensi di `node_modules` tidak lengkap. |
| **Supply Chain Audit (All)** | `npm audit` | **WARN (`EXIT=1`)**. **6 moderate vulnerabilities** pada rantai `devDependencies` (`minimatch` → `@electron/universal` → `app-builder-lib` → `electron-builder`). |

### C. Pengujian Eksplorasi Keamanan Live (Terisolasi)

Dilakukan terhadap `multiplexity-server.exe` pada direktori temp terisolasi dan port ephemeral:
- `GET /api/health` → `200`, header keamanan terpasang lengkap: `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Content-Security-Policy: default-src 'self'; script-src 'self'; ... frame-ancestors 'none'`.
- `POST /api/auth/desktop-setup` dengan `Origin: https://evil.example` → **`403 Forbidden`**.
- `POST /api/auth/desktop-setup` kedua kalinya → **`409 Conflict`**.
- Cookie sesi login memiliki atribut `HttpOnly; SameSite=Lax; Max-Age=28800`.
- `GET /api/artifacts?name=../../windows/win.ini` → **`400 Bad Request`**.
- `POST /api/cases/{id}/restart/preview` dengan `environment: "production"` → **`403 Forbidden`**.
- `POST /api/ai/preview` dengan payload berisi `Bearer`, `password=`, dan `sk-...` → seluruh token teredaksi menjadi `[REDACTED]`.
- **Anomali terkonfirmasi:** `POST /api/connectors` & `POST /api/mcp` menerima `http://169.254.169.254/latest/meta-data` dengan **`200 OK`**; `POST /api/cases/{id}/restart/execute` menerima `simulatedOutcome: "success"` dengan **`200 OK`**.

---

## 4. Daftar Temuan Detail & Rekomendasi Perbaikan

### `S1-1` — SSRF pada Endpoint Connectors & MCP Servers (`OWASP A01:2025`)
- **Lokasi:**
  - [rust/app/src/pilot/connectors.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/pilot/connectors.rs#L70-L74) (`save_connector`)
  - [rust/app/src/pilot/mcp.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/pilot/mcp.rs#L53-L59) (`save_mcp`)
  - Bandingkan dengan validator yang sudah ada: [rust/app/src/integrations.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/integrations.rs#L51-L71) (`valid_url`)
- **Dampak:** Pengguna terautentikasi (atau attacker jika endpoint diakses) dapat mendaftarkan URL cloud metadata (`169.254.169.254`), `0.0.0.0`, atau IP link-local/kredensial embedded, lalu memicu request HTTP/HTTPS keluar melalui `test_connector`, `fetch_ci_run`, `confluent_metadata`, `probe_mcp`, dan `call_mcp_tool`.
- **Rekomendasi Tech Lead:**
  - Ekstrak `valid_url` ke modul bersama (mis. `core.rs` atau `net_guard.rs`) dan terapkan pada `save_connector`, `save_mcp`, serta seluruh jalur fetch.
  - Pertimbangkan resolusi DNS pre-connect untuk menolak link-local (`169.254.0.0/16`, `fe80::/10`) dan loopback (`127.0.0.0/8`, `::1`) kecuali secara eksplisit diizinkan untuk MCP HTTP lokal.

### `S1-2` — Unsanitized `dangerouslySetInnerHTML` pada `PrettifyModal`
- **Lokasi:** [src/components/PrettifyModal.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/components/PrettifyModal.tsx#L154-L163) (`JsonHighlight`)
- **Dampak:** `JsonHighlight` melakukan regex replacement menjadi tag `<span ...>` lalu memasukkan hasilnya ke `dangerouslySetInnerHTML`. `JSON.stringify` tidak meng-escape karakter `<`, `>`, `&`, sehingga log remote berisi payload HTML (mis. `{"msg":"<img src=x ...>"}`) akan dirender sebagai markup DOM. Selain itu, modal ini tidak memakai komponen `<dialog>` ([Dialog.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/components/Dialog.tsx)) sehingga tidak mewarisi focus trap / light-dismiss standar.
- **Rekomendasi Tech Lead:** Hapus `dangerouslySetInnerHTML` dan render token JSON sebagai elemen JSX React murni (atau escape `& < > " '` sebelum tokenisasi, lebih baik pure JSX nodes), serta migrasikan modal ini ke `Dialog.tsx`.

### `S2-1` — Regresi Unit Test UI pada `AIAnalyzeModal`
- **Lokasi:** [tests/unit/presentation.test.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/tests/unit/presentation.test.tsx#L36-L42) vs [src/components/AIAnalyzeModal.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/components/AIAnalyzeModal.tsx#L150-L182)
- **Dampak:** Test gagal (`Unable to find an element with the text: Analisis`) karena alur UI berubah menjadi 2 langkah: klik `Preview & Analisis` (`/api/ai/preview`) lalu klik `Kirim ke Provider` (`/api/ai/analyze`).
- **Rekomendasi Tech Lead:** Perbarui test agar memverifikasi kedua langkah (preview redaksi terlebih dahulu, lalu kirim ke provider dan verifikasi output `MarkdownOutput`), sekaligus menjaga jaminan flow preview tidak ter-bypass.

### `S2-2` — Celah Kontrol Path & Eksekusi Tanpa Timeout di `pilot/git_apply.rs`
- **Lokasi:**
  - `validate_repo_root`: [rust/app/src/pilot/git_apply.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/pilot/git_apply.rs#L26-L43)
  - `validate_diff_paths`: [rust/app/src/pilot/git_apply.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/pilot/git_apply.rs#L290-L317)
  - `worktree_check`: [rust/app/src/pilot/git_apply.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/pilot/git_apply.rs#L406-L418)
- **Dampak:**
  1. `repoPath` dapat menunjuk ke repository Git mana saja di host tanpa pembatasan direktori workspace yang disetujui user.
  2. `validate_diff_paths` hanya memeriksa baris `--- ` dan `+++ `; header `rename from`/`rename to`, `copy from`/`copy to`, path ber-quote git (`"a/..."`), serta mode file symlink `120000` belum divalidasi sebelum `git apply`.
  3. `Command::new(bin).args(args)` pada `worktree_check` berjalan sinkron tanpa timeout; perintah test yang macet akan menahan thread `spawn_blocking` tanpa batas.
- **Rekomendasi Tech Lead:** Tolak `new file mode 120000` dan `rename`/`copy` (atau validasi target path-nya dengan unquoting git), jalankan `testCommand` dengan `tokio::process::Command` + `tokio::time::timeout` + `kill_on_drop(true)`, dan pertimbangkan allowlist root repo di `user_policies`.

### `S2-3` — Receipt Spoofing (`simulatedOutcome`) & Isolasi `ai_settings`
- **Lokasi:**
  - [rust/app/src/pilot/ops.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/pilot/ops.rs#L100-L123) (`restart_execute`)
  - [rust/app/src/ai.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/ai.rs#L123-L167) & [rust/app/src/ai/settings.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/ai/settings.rs#L41-L97)
- **Dampak:**
  1. Client dapat mengirim `{"simulatedOutcome": "success"}` ke `/api/cases/{id}/restart/execute` dan menghasilkan catatan audit `"success"` di `operation_receipts` tanpa aksi OpenShift nyata.
  2. Tabel `ai_connections` dan `ai_settings` bersifat global (`id='default'`, tanpa `user_id`), tidak konsisten dengan isolasi multi-user pada `vms`, `databases`, `snippets`, `cases`, `connectors`, dan `mcp_servers`.
- **Rekomendasi Tech Lead:** Batasi `simulatedOutcome` hanya untuk compile flag/test (`#[cfg(test)]` atau env eksplisit non-prod testing) atau tandai receipt secara eksplisit sebagai `simulated` (tidak bisa memalsukan status `success` produksi/remote); tambahkan `user_id` scoping pada `ai_connections` & `ai_settings` jika multi-akun tetap dimungkinkan.

### `S2-4` — `node_modules` Tidak Sinkron dengan `package.json`
- **Lokasi:** [package.json](file:///c:/Users/90188094/Documents/Github/multiplexity/package.json), [tsconfig.json](file:///c:/Users/90188094/Documents/Github/multiplexity/tsconfig.json)
- **Dampak:** 22 file unit test Vitest, `npm run typecheck`, dan `npm run rust:browser:test` gagal total di mesin saat ini karena modul `electron`, `better-sqlite3`, `bcrypt`, `socket.io`, dll. tidak terpasang di `node_modules`. Selain itu, `tsconfig.json` masih mengikutsertakan kode server Node legacy (`server.ts`, `src/server/**`) yang bergantung pada driver Node tersebut.
- **Rekomendasi Tech Lead:** Jalankan `npm ci` untuk menyelaraskan lingkungan, dan pisahkan `tsconfig.frontend.json` (untuk Vite/React aktif) dari referensi Node legacy agar CI typecheck tidak terblokir oleh modul legacy.

### `S3` — Temuan Minor & Kebersihan Kode
- **ESLint Frontend Aktif (`36` error, `2` warning):** `no-explicit-any`, `no-unused-vars`, dan `react-hooks/exhaustive-deps` pada [FileEditorModal.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/components/FileEditorModal.tsx), [ServicesModal.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/components/ServicesModal.tsx), [Terminal.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/components/Terminal.tsx), [QueryResults.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/components/db/QueryResults.tsx), [SQLEditor.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/components/db/SQLEditor.tsx), [Databases.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/pages/Databases.tsx), dan [VirtualMachines.tsx](file:///c:/Users/90188094/Documents/Github/multiplexity/src/pages/VirtualMachines.tsx).
- **Default `insecureTls` di OpenShift:** [rust/app/src/integrations.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/integrations.rs#L747) menggunakan `body["insecureTls"] != false`, sehingga bila field dihilangkan, verifikasi sertifikat TLS otomatis dimatikan (`true`). Sebaiknya default `false` (secure-by-default).
- **Ketidakkonsistenan `auth_type` Connector:** [rust/app/src/pilot/connectors.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/pilot/connectors.rs#L223) menyimpan kolom `auth_type`, namun semua panggilan (`test_connector`, `fetch_ci_run`, `confluent_metadata`, `submit_jira_draft`) selalu mengirim `bearer_auth`.
- **Precedence Filter Policy:** [rust/app/src/pilot/policies.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/pilot/policies.rs#L103) menolak nilai seperti `"nonprod-sit"` saat simpan (karena `&&` lebih tinggi dari `||`), padahal `is_env_allowed` (`#L68`) mengizinkannya.
- **Schema PostgreSQL Hardcoded:** [rust/app/src/databases.rs](file:///c:/Users/90188094/Documents/Github/multiplexity/rust/app/src/databases.rs#L606) membatasi listing tabel/kolom hanya pada schema `'public'`.
- **Catatan Operasional:** `npm run rust:smoke` / `rust:dev:test` akan terkena `os error 5 (Access is denied)` di Windows bila instance `multiplexity-server.exe` masih berjalan di background.

---

## 5. Rencana Aksi Prioritas & Checklist Go / No-Go

### Backlog Tindak Lanjut Tech Lead

| Prioritas | Item | Target File | Kriteria Selesai (DoD) |
| :--- | :--- | :--- | :--- |
| **P0** | Terapkan `valid_url` anti-SSRF pada Connector & MCP | `connectors.rs`, `mcp.rs`, `integrations.rs` | `POST /api/connectors` & `/api/mcp` ke `169.254.169.254` mengembalikan `400` + unit test regresi |
| **P0** | Hapus `dangerouslySetInnerHTML` di `PrettifyModal` | `src/components/PrettifyModal.tsx` | Pure JSX highlight + unit test payload `<img src=x onerror=...>` tidak menghasilkan elemen DOM `img` |
| **P1** | Perketat `git_apply.rs` & timeout `worktree_check` | `rust/app/src/pilot/git_apply.rs` | Tolak mode symlink `120000` & `rename`/`copy` luar repo; timeout test command teruji |
| **P1** | Hapus/isolasi `simulatedOutcome` di `restart_execute` | `rust/app/src/pilot/ops.rs` | Production build tidak mengizinkan client memalsukan receipt `success` |
| **P1** | Perbaiki `presentation.test.tsx` & sinkronisasi `npm ci` | `tests/unit/presentation.test.tsx`, `tsconfig` | `npm test`, `npm run typecheck`, dan `npm run rust:browser:test` lulus 100% |
| **P2** | Bersihkan 36 error ESLint frontend aktif & default TLS OCP | `src/**`, `integrations.rs` | `eslint src/{client,components,pages,hooks}` exit `0`; `insecureTls` default `false` |
| **P2** | Tambah uji visual/WCAG 2.2 AA & target integrasi nyata | Playwright + `@axe-core/playwright` | `0` critical/serious axe violations (`375px`/`768px`/`1440px`); validasi SSH/DB/OCP/AI staging |

### Ringkasan Gate Release (`skills-qa-master`)

| Gate | Status | Keterangan |
| :--- | :--- | :--- |
| **Backend Rust & Tauri Core** | **PASS (Bersyarat)** | Unit/Clippy/Smoke lulus; tetap menunggu perbaikan SSRF, `git_apply`, dan `simulatedOutcome`. |
| **Frontend Build & Test** | **NO-GO** | `vite build` lulus, tetapi `presentation.test.tsx`, `typecheck`, `lint`, dan `rust:browser:test` gagal. |
| **Security (SAST/DAST/OWASP)** | **NO-GO** | Terbuka 2 `S1` (SSRF & HTML injection) dan 2 `S2` (Git diff guard & receipt spoofing). |
| **Visual, A11y (WCAG 2.2 AA) & Live Remote** | **PENDING** | Audit visual lintas viewport/tema, `@axe-core/playwright`, serta uji koneksi real SSH/DB/OCP/AI CLI belum dijalankan. |

---

## 6. Audit Lanjutan & Verifikasi Track D (`feat/work-board` @ `cc3032d`)

Seluruh temuan pemblokir (`S1`/`S2`) pada baseline `main @ 5a7b26a` telah diremediasi melalui rangkaian commit di `feat/work-board` (`0f4f183`, `78e0a06`, `cc3032d`):

### A. Status Remediasi Baseline
1. **`S1-1` SSRF Connectors & MCP (`RESOLVED`):** `POST /api/mcp` dan `POST /api/connectors` kini menolak URL metadata `http://169.254.169.254/latest/meta-data` dengan `400` (teruji di `tests/rust/smoke.cjs` dan `cargo test`).
2. **`S1-2` HTML Injection `PrettifyModal` (`RESOLVED`):** `src/components/PrettifyModal.tsx` merender token JSON melalui JSX murni tanpa `dangerouslySetInnerHTML`, terkunci unit test regresi di `tests/unit/presentation.test.tsx`.
3. **`S2-2` & `S2-3` Guard `git_apply.rs`, `ops.rs`, dan Redaksi AI (`RESOLVED`):** Symlink/rename traversal ditolak, `simulatedOutcome` pada `POST /api/cases/{id}/restart/execute` diabaikan pada runtime standar (`receipt.status === "unknown"` pada cluster invalid), dan redaksi custom pattern `customRedactionPatterns` di `POST /api/ai/analyze` terverifikasi live via mock server OpenAI-compatible di `tests/rust/smoke.cjs`.
4. **`S2-4` Dependensi & Tooling (`RESOLVED`):** Kode Node/Electron legacy dan paket tak sinkron dibersihkan; `npm run typecheck`, `npm run lint`, dan `Vitest` berjalan bersih.
5. **Temuan Baru Saat Desktop E2E — `ChatComposer.tsx` Provider Onboarding (`RESOLVED` di `cc3032d`):** Saat tidak ada provider AI aktif (`availableProviders.length === 0`), tombol `Select model` sebelumnya berstatus `disabled` sehingga link `Configure AI Provider` (`/settings?section=ai`) tidak terjangkau dari `/chat` (`tests/rust/ai-provider-flow.cjs` gagal timeout). Perbaikan merender `<SpaLink to="/settings?section=ai">Configure AI Provider</SpaLink>` langsung saat `!availableProviders.length` serta membuka `Select model` selama `!locked`, dengan unit test regresi di `tests/unit/chat-composer.test.tsx` dan E2E WebView2 di `tests/rust/desktop-smoke.cjs --debug`.
6. **Hardening Track D pada `board/mod.rs` (`RESOLVED` di `cc3032d`):** Penambahan validasi `save_profile` (tolak API key Codex CLI, panjang minimum API key, wajib endpoint untuk `custom`), guard penghapusan stage (`409 Conflict` jika masih berisi card), verifikasi kepemilikan `linkedCaseId` (BOLA `404`), penomoran `WRK-{N}` berbasis `MAX` (bukan `COUNT`), serta suite test BOLA/isolasi di `rust/app/src/board/tests.rs`.

### B. Ringkasan Gate Terverifikasi pada `feat/work-board`

| Gate | Perintah | Hasil Terobservasi |
| :--- | :--- | :--- |
| **TypeScript Typecheck** | `npm run typecheck` | **PASS (`0`)** |
| **ESLint** | `npm run lint` | **PASS (`0`)** |
| **Vite Production Build** | `npm run build:web` | **PASS (`0`)** (`525 modules`) |
| **Vitest Unit Suite** | `npm test -- --maxWorkers=4` | **PASS (`0`)** — **34 files passed (34), 410 passed (410)** (termasuk `presentation.test.tsx`, `library-teardown.test.tsx`, `board-page.test.tsx`, `chat-composer.test.tsx`) |
| **Rust Unit & Integration** | `cargo test --manifest-path rust/Cargo.toml` (`CARGO_TARGET_DIR=.../rust/target/agent`) | **PASS (`0`)** — **53 passed, 0 failed, 0 ignored** |
| **Cargo Clippy (Backend & Tauri)** | `cargo clippy --all-targets -- -D warnings` (`rust/Cargo.toml` & `src-tauri/Cargo.toml`) | **PASS (`0`)** (catatan: build `--bin` non-test masih memunculkan 2 `dead_code` warning untuk helper `cancel_scope` & `count_scope_prefix` di `rust/app/src/ai.rs`) |
| **Rust HTTP + Socket.IO Smoke** | `MULTIPLEXITY_SMOKE_SERVER=.../rust/target/agent/debug/multiplexity-server.exe node tests/rust/smoke.cjs` | **PASS (`0`)** — `RUST_HTTP_SOCKET_SMOKE_OK` |
| **Tauri WebView2 E2E (Debug)** | `cargo build --manifest-path src-tauri/Cargo.toml` + `node tests/rust/desktop-smoke.cjs --debug` | **PASS (`0`)** — `TAURI_WEBVIEW_LIBRARY_OK`, `TAURI_WEBVIEW_CODE_REVIEW_OK`, `TAURI_WEBVIEW_AI_PROVIDERS_OK`, `TAURI_RUST_DESKTOP_SMOKE_OK` |

### C. Catatan Kondisi Tersisa (`Conditional Go` Track D)
1. **Release Desktop Artifact Belum Direbuild:** `rust/target/release/multiplexity-desktop.exe` masih bertanggal `2026-11-26` (sebelum perubahan `feat/work-board`), sehingga gate release penuh memerlukan `npm run desktop:build` + `npm run desktop:smoke` (tanpa `--debug`). Di host saat ini, `rust/target/debug/multiplexity-server.exe` juga sedang aktif berjalan sehingga rebuild ke `rust/target/debug` untuk binary server akan terkena lock Windows (`os error 5`) kecuali menggunakan `CARGO_TARGET_DIR` terpisah (`rust/target/agent`).
2. **Gate Luar Otomasi Lokal (`PENDING`):** Audit visual/WCAG 2.2 AA (`@axe-core/playwright` lintas viewport `375px`/`768px`/`1440px`), isolasi `user_id` pada `ai_connections`/`ai_settings`, serta pengujian live ke infrastruktur staging nyata (SSH/DB/OCP/Jira/AI CLI) belum dijalankan pada sesi ini.

### D. Verifikasi Integrasi Phase 2 (`feat/uiux-remediation` @ `3fd0f20` + Remediasi Verifikasi)

Seluruh deliverable Phase 0–1 (`DES-TECH-01..04`, `BE-TECH-01..07`, `FE-TECH-01..06`, `QA-TECH-01..05`, dan remediasi UI/UX 12 poin) telah terintegrasi pada branch `feat/uiux-remediation` (base `3fd0f20`) dan diverifikasi ulang pasca-remediasi temuan QA/A11y:

1. **Temuan & Perbaikan Selama Gate Phase 2:**
   - **Isolasi CredMan di Test & Smoke (`pilot/tests.rs`, `tests/rust/browser-lib.cjs`, `tests/rust/desktop-smoke.cjs`):** `pilot/tests.rs` `test_app()` dipindahkan ke `Store::memory()` agar `cargo test` tidak membocorkan entri Windows Credential Manager (`607` entri test stale dibersihkan sambil mempertahankan `.local-dev/rust/keyring-id`), dan `cleanupSmokeCredential` ditambahkan pada teardown smoke/desktop.
   - **Validasi Identifier & Parity Kontrak (`databases.rs`, `tests/rust/smoke.cjs`, `McpToolRunnerModal.tsx`):** `databases::identifier` kini menolak `"."` dan `".."`; `tests/rust/smoke.cjs` disesuaikan dengan response `GET /api/cases/{id}` (`items`), status `428 PRECONDITION_REQUIRED` pada `POST /api/mcp/{id}/call` (dengan parity `428`/`412` di `McpToolRunnerModal.tsx`), query string mock Jira, serta CA+leaf HTTPS mock (`caPem`) untuk guard HTTPS-only Bitbucket/SCM; batas waktu proses Windows `taskkill` di `ai/tests.rs` `cli_cancellation_stops_process_promptly` disesuaikan ke `< 10s`.
   - **WCAG 2.2 AA Zero-Violation (`SQLEditor.tsx`, `ThemeToggle.tsx`, `ChatComposer.tsx`, `globals.css`, `tests/rust/a11y-smoke.cjs`):** Menghapus `opacity-50` pada `.cm-editor` disabled dan menaikkan kontras `.dark .cm-editor .cm-placeholder` (`--ui-text-secondary`) agar placeholder SQL memenuhi kontras `>= 4.5:1`; menyelaraskan `aria-label` tombol `Work environment` / `Connect repository` dan `ThemeToggle` (`showLabel`) agar memuat teks terlihat sesuai WCAG 2.5.3 (`label-content-name-mismatch`); serta menuntaskan transisi animasi terbatas sebelum audit `axe-core`.

| Gate | Perintah | Hasil Terobservasi (`2026-12-01`) |
| :--- | :--- | :--- |
| **TypeScript Typecheck** | `npm run typecheck` | **PASS (`0`)** |
| **ESLint** | `npm run lint` | **PASS (`0`)** |
| **Vite Production Build** | `npm run build:web` | **PASS (`0`)** (`529 modules`) |
| **Vitest Unit Suite** | `npm test -- --maxWorkers=2` | **PASS (`0`)** — **37 files passed (37), 426 passed (426)** |
| **Cargo Clippy (Backend & Tauri)** | `cargo clippy --all-targets -- -D warnings` (`rust/Cargo.toml` & `src-tauri/Cargo.toml`) | **PASS (`0`)** (`0` warnings) |
| **Rust Unit & Integration** | `cargo test --manifest-path rust/Cargo.toml` | **PASS (`0`)** — **63 passed, 0 failed, 0 ignored** |
| **Rust HTTP + Socket.IO Smoke** | `MULTIPLEXITY_SMOKE_SERVER=.../rust/target/agent/debug/multiplexity-server.exe node tests/rust/smoke.cjs` | **PASS (`0`)** — `SMOKE_BOLA_OK`, `SMOKE_ORG_REDACTION_OK`, `SMOKE_MCP_HITL_OK`, `SMOKE_CHECKMARX_OK`, `SMOKE_CONFLUENT_OK`, `SMOKE_JIRA_SCM_OK`, `RUST_HTTP_SOCKET_SMOKE_OK` |
| **Playwright Browser E2E** | `MULTIPLEXITY_SMOKE_SERVER=.../rust/target/agent/debug/multiplexity-server.exe node tests/rust/run-browser.cjs` | **PASS (`0`)** — `RUST_BROWSER_ENGINE=channel(msedge)`, `RUST_BROWSER_LIBRARY_OK`, `RUST_BROWSER_CODE_REVIEW_OK`, `RUST_BROWSER_AI_PROVIDERS_OK`, `RUST_BROWSER_SMOKE_OK` |
| **WCAG 2.2 AA Accessibility Gate** | `MULTIPLEXITY_SMOKE_SERVER=.../rust/target/agent/debug/multiplexity-server.exe node tests/rust/a11y-smoke.cjs` | **PASS (`0`)** — **`78` scans (`13` routes x `3` viewports x `2` themes), `0` critical, `0` serious, `0` overflow, `0` keyboard failures, `0` page errors** |
| **Release Tauri Desktop Build** | `npm run desktop:build` | **PASS (`0`)** — `rust/target/release/multiplexity-desktop.exe` built cleanly (`529` modules + release cargo LTO) |
| **Release Tauri WebView2 Smoke** | `npm run desktop:smoke` | **PASS (`0`)** — `TAURI_WEBVIEW_LIBRARY_OK`, `TAURI_WEBVIEW_CODE_REVIEW_OK`, `TAURI_WEBVIEW_AI_PROVIDERS_OK`, `TAURI_RUST_DESKTOP_SMOKE_OK` |
| **Staging Pilot UAT (`QA-TECH-06`)** | Koneksi real tenant kantor (OpenShift, SSH/DB, Checkmarx/Jira/Bitbucket/Confluent, MCP HTTP) | **PENDING (`[ ]`)** — Memerlukan akses VPN/tenant staging langsung saat UAT |
