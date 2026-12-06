use crate::AppError;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce, aead::Aead};
use base64::{Engine, engine::general_purpose::STANDARD};
use rand::RngCore;
use rusqlite::{
    Connection, params_from_iter,
    types::{Value as SqlValue, ValueRef},
};
use serde_json::{Map, Value, json};
use std::{path::Path, sync::Mutex, time::Duration};
#[cfg(any(windows, test))]
mod key_identity;

pub struct Store {
    connection: Mutex<Connection>,
    key: [u8; 32],
}
pub struct Encrypted {
    pub ciphertext: String,
    pub iv: String,
    pub auth_tag: String,
}
fn db_error(_: rusqlite::Error) -> AppError {
    AppError::internal("Local database operation failed")
}
fn io_error(_: std::io::Error) -> AppError {
    AppError::internal("Local storage operation failed")
}

impl Store {
    pub fn open(directory: &Path) -> Result<Self, AppError> {
        std::fs::create_dir_all(directory).map_err(io_error)?;
        if std::fs::symlink_metadata(directory)
            .map_err(io_error)?
            .file_type()
            .is_symlink()
        {
            return Err(AppError::bad_request("Data directory cannot be a symlink"));
        }
        let key = load_key(directory)?;
        Self::initialize(
            Connection::open(directory.join("multiplexity.db")).map_err(db_error)?,
            key,
        )
    }
    fn initialize(connection: Connection, key: [u8; 32]) -> Result<Self, AppError> {
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(db_error)?;
        connection
            .execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .map_err(db_error)?;
        connection
            .execute_batch(include_str!("schema.sql"))
            .map_err(db_error)?;
        for (table, column, definition) in [
            ("users", "auth_version", "INTEGER NOT NULL DEFAULT 0"),
            ("ai_connections", "endpoint", "TEXT NOT NULL DEFAULT ''"),
            ("ai_connections", "profile_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("vms", "user_id", "TEXT NOT NULL DEFAULT ''"),
            ("vms", "auth_type", "TEXT NOT NULL DEFAULT 'password'"),
            ("vms", "private_key_encrypted", "TEXT NOT NULL DEFAULT ''"),
            ("vms", "private_key_iv", "TEXT NOT NULL DEFAULT ''"),
            ("vms", "private_key_auth_tag", "TEXT NOT NULL DEFAULT ''"),
            ("vms", "passphrase_encrypted", "TEXT NOT NULL DEFAULT ''"),
            ("vms", "passphrase_iv", "TEXT NOT NULL DEFAULT ''"),
            ("vms", "passphrase_auth_tag", "TEXT NOT NULL DEFAULT ''"),
            (
                "database_connections",
                "user_id",
                "TEXT NOT NULL DEFAULT ''",
            ),
            ("database_connections", "ssl_mode", "TEXT NOT NULL DEFAULT ''"),
            // Existing rows migrate to read-only; writes need an explicit opt-in.
            ("database_connections", "read_only", "INTEGER NOT NULL DEFAULT 1"),
            ("database_connections", "environment", "TEXT NOT NULL DEFAULT ''"),
            ("openshift_clusters", "ca_pem", "TEXT NOT NULL DEFAULT ''"),
            ("vms", "environment", "TEXT NOT NULL DEFAULT ''"),
            ("openshift_clusters", "environment", "TEXT NOT NULL DEFAULT ''"),
            ("kong_connections", "environment", "TEXT NOT NULL DEFAULT ''"),
            ("ai_conversations", "project_id", "TEXT NOT NULL DEFAULT ''"),
            ("ai_conversations", "pinned", "INTEGER NOT NULL DEFAULT 0"),
        ] {
            let mut query = connection
                .prepare(&format!("PRAGMA table_info('{table}')"))
                .map_err(db_error)?;
            let columns = query
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            if !columns.iter().any(|value| value == column) {
                connection
                    .execute_batch(&format!(
                        "ALTER TABLE {table} ADD COLUMN {column} {definition}"
                    ))
                    .map_err(db_error)?;
            }
        }
        if connection.prepare("SELECT runtime FROM ai_conversations LIMIT 0").is_err() {
            let migration = connection.unchecked_transaction().map_err(db_error)?;
            migration.execute_batch(
                "ALTER TABLE ai_conversations ADD COLUMN runtime TEXT NOT NULL DEFAULT ''
                    CHECK(runtime IN ('', 'codex-app-server'));
                 UPDATE ai_conversations AS c SET runtime='codex-app-server'
                 WHERE EXISTS (
                    SELECT 1 FROM ai_chat_messages m
                    WHERE m.user_id=c.user_id AND m.conversation_id=c.id AND m.role='assistant'
                 ) AND NOT EXISTS (
                    SELECT 1 FROM ai_chat_messages m
                    WHERE m.user_id=c.user_id AND m.conversation_id=c.id AND m.role='assistant'
                    AND CASE WHEN json_valid(m.metadata)
                             THEN json_extract(m.metadata,'$.runtime') IS NOT 'codex-app-server'
                             ELSE 1 END
                 );",
            ).map_err(db_error)?;
            migration.commit().map_err(db_error)?;
        }
        connection.execute_batch("CREATE TABLE IF NOT EXISTS rust_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS rust_session_expiry ON rust_sessions(expires);").map_err(db_error)?;
        connection.execute_batch(
            r#"CREATE TABLE IF NOT EXISTS evidence_cases(
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                service_name TEXT NOT NULL DEFAULT '',
                environment TEXT NOT NULL DEFAULT '',
                namespace_name TEXT NOT NULL DEFAULT '',
                workload_name TEXT NOT NULL DEFAULT '',
                repo_path TEXT NOT NULL DEFAULT '',
                revision TEXT NOT NULL DEFAULT '',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS evidence_cases_user_idx ON evidence_cases(user_id, updated_at DESC);
            CREATE TABLE IF NOT EXISTS evidence_items(
                id TEXT PRIMARY KEY,
                case_id TEXT NOT NULL REFERENCES evidence_cases(id) ON DELETE CASCADE,
                user_id TEXT NOT NULL,
                source_type TEXT NOT NULL CHECK(source_type IN ('openshift_log','sarif','ci_run','note')),
                cluster_label TEXT NOT NULL DEFAULT '',
                namespace_name TEXT NOT NULL DEFAULT '',
                pod_name TEXT NOT NULL DEFAULT '',
                source_url TEXT NOT NULL DEFAULT '',
                source_time TEXT NOT NULL DEFAULT '',
                redaction_status TEXT NOT NULL DEFAULT 'clean',
                dedup_key TEXT NOT NULL DEFAULT '',
                content TEXT NOT NULL,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS evidence_items_case_idx ON evidence_items(case_id, user_id, created_at DESC);
            CREATE TABLE IF NOT EXISTS pilot_connectors(
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('bamboo','sonarqube','jira','bitbucket','ghes','checkmarx','confluent')),
                label TEXT NOT NULL,
                base_url TEXT NOT NULL,
                auth_type TEXT NOT NULL DEFAULT 'bearer',
                token_encrypted TEXT NOT NULL DEFAULT '',
                token_iv TEXT NOT NULL DEFAULT '',
                token_auth_tag TEXT NOT NULL DEFAULT '',
                insecure_tls INTEGER NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_status TEXT NOT NULL DEFAULT 'untested',
                last_version TEXT NOT NULL DEFAULT '',
                last_checked_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS user_policies(
                user_id TEXT PRIMARY KEY,
                allowed_nonprod_envs TEXT NOT NULL DEFAULT '["dev","development","sit","uat","staging","qa","nonprod","sandbox"]',
                custom_redaction_patterns TEXT NOT NULL DEFAULT '[]',
                max_ai_payload_chars INTEGER NOT NULL DEFAULT 32000,
                allowed_test_commands TEXT NOT NULL DEFAULT '[]',
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS mcp_servers(
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                label TEXT NOT NULL,
                transport TEXT NOT NULL CHECK(transport IN ('stdio','http')),
                target TEXT NOT NULL,
                args_json TEXT NOT NULL DEFAULT '[]',
                token_encrypted TEXT NOT NULL DEFAULT '',
                token_iv TEXT NOT NULL DEFAULT '',
                token_auth_tag TEXT NOT NULL DEFAULT '',
                insecure_tls INTEGER NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_status TEXT NOT NULL DEFAULT 'untested',
                tools_json TEXT NOT NULL DEFAULT '[]',
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS jira_drafts(
                id TEXT PRIMARY KEY,
                case_id TEXT NOT NULL REFERENCES evidence_cases(id) ON DELETE CASCADE,
                user_id TEXT NOT NULL,
                project_key TEXT NOT NULL DEFAULT '',
                summary TEXT NOT NULL,
                body TEXT NOT NULL DEFAULT '',
                acceptance_criteria TEXT NOT NULL DEFAULT '',
                evidence_links_json TEXT NOT NULL DEFAULT '[]',
                issue_key TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'draft',
                idempotency_key TEXT NOT NULL DEFAULT '',
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS operation_receipts(
                id TEXT PRIMARY KEY,
                case_id TEXT,
                user_id TEXT NOT NULL,
                actor TEXT NOT NULL,
                action_type TEXT NOT NULL,
                cluster_id TEXT NOT NULL DEFAULT '',
                cluster_label TEXT NOT NULL DEFAULT '',
                namespace_name TEXT NOT NULL DEFAULT '',
                workload_name TEXT NOT NULL DEFAULT '',
                workload_kind TEXT NOT NULL DEFAULT '',
                environment TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL CHECK(status IN ('success','denied','timeout','unknown')),
                summary TEXT NOT NULL DEFAULT '',
                post_check TEXT NOT NULL DEFAULT '',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS operation_receipts_user_idx ON operation_receipts(user_id, created_at DESC);"#,
        ).map_err(db_error)?;
        if let Ok(sql) = connection.query_row(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='pilot_connectors'",
            [],
            |row| row.get::<_, String>(0),
        ) && !sql.contains("confluent")
        {
            connection
                .execute_batch(
                    "ALTER TABLE pilot_connectors RENAME TO pilot_connectors_old;
                     CREATE TABLE pilot_connectors(
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL,
                        kind TEXT NOT NULL CHECK(kind IN ('bamboo','sonarqube','jira','bitbucket','ghes','checkmarx','confluent')),
                        label TEXT NOT NULL,
                        base_url TEXT NOT NULL,
                        auth_type TEXT NOT NULL DEFAULT 'bearer',
                        token_encrypted TEXT NOT NULL DEFAULT '',
                        token_iv TEXT NOT NULL DEFAULT '',
                        token_auth_tag TEXT NOT NULL DEFAULT '',
                        insecure_tls INTEGER NOT NULL DEFAULT 0,
                        enabled INTEGER NOT NULL DEFAULT 1,
                        last_status TEXT NOT NULL DEFAULT 'untested',
                        last_version TEXT NOT NULL DEFAULT '',
                        last_checked_at DATETIME,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                     );
                     INSERT INTO pilot_connectors SELECT * FROM pilot_connectors_old;
                     DROP TABLE pilot_connectors_old;",
                )
                .map_err(db_error)?;
        }
        let has_ghes_ca = connection
            .prepare("SELECT ghes_ca_pem FROM pilot_connectors LIMIT 0")
            .is_ok();
        if !has_ghes_ca {
            connection.execute("ALTER TABLE pilot_connectors ADD COLUMN ghes_ca_pem TEXT NOT NULL DEFAULT ''", [])
                .map_err(db_error)?;
        }
        let has_connector_config = connection
            .prepare("SELECT config_json FROM pilot_connectors LIMIT 0")
            .is_ok();
        if !has_connector_config {
            connection.execute("ALTER TABLE pilot_connectors ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}'", [])
                .map_err(db_error)?;
        }
        let has_mcp_ca = connection
            .prepare("SELECT ca_pem FROM mcp_servers LIMIT 0")
            .is_ok();
        if !has_mcp_ca {
            connection.execute("ALTER TABLE mcp_servers ADD COLUMN ca_pem TEXT NOT NULL DEFAULT ''", [])
                .map_err(db_error)?;
        }
        let has_allowed_roots = connection
            .prepare("SELECT allowed_repo_roots FROM user_policies LIMIT 0")
            .is_ok();
        if !has_allowed_roots {
            connection.execute("ALTER TABLE user_policies ADD COLUMN allowed_repo_roots TEXT NOT NULL DEFAULT '[]'", [])
                .map_err(db_error)?;
        }
        connection.execute_batch(
            "CREATE INDEX IF NOT EXISTS evidence_items_dedup_idx ON evidence_items(case_id, user_id, dedup_key);
             CREATE TABLE IF NOT EXISTS schema_migrations(
                name TEXT PRIMARY KEY,
                applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
             );
             CREATE TABLE IF NOT EXISTS ai_connections_v2(
                user_id TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT NOT NULL DEFAULT '',
                api_key_encrypted TEXT NOT NULL DEFAULT '',
                api_key_iv TEXT NOT NULL DEFAULT '',
                api_key_auth_tag TEXT NOT NULL DEFAULT '',
                cli_path TEXT NOT NULL DEFAULT '',
                endpoint TEXT NOT NULL DEFAULT '',
                profile_json TEXT NOT NULL DEFAULT '{}',
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (user_id, provider)
             );
             CREATE TABLE IF NOT EXISTS ai_settings_v2(
                user_id TEXT PRIMARY KEY,
                provider TEXT NOT NULL DEFAULT 'openai',
                model TEXT NOT NULL DEFAULT 'gpt-4o-mini',
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
             );"
        ).map_err(db_error)?;
        let migrated_ai: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE name='be_tech_01_ai_user_isolation')",
                [],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if !migrated_ai {
            let mut stmt = connection
                .prepare("SELECT id FROM users ORDER BY created_at ASC, rowid ASC LIMIT 2")
                .map_err(db_error)?;
            let user_ids = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            if user_ids.len() == 1 {
                let owner_id = &user_ids[0];
                connection
                    .execute(
                        "INSERT OR IGNORE INTO ai_connections_v2(user_id,provider,model,api_key_encrypted,api_key_iv,api_key_auth_tag,cli_path,endpoint,profile_json,updated_at)
                         SELECT ?,provider,model,api_key_encrypted,api_key_iv,api_key_auth_tag,cli_path,endpoint,profile_json,updated_at FROM ai_connections",
                        [owner_id],
                    )
                    .map_err(db_error)?;
                connection
                    .execute(
                        "INSERT OR IGNORE INTO ai_settings_v2(user_id,provider,model,updated_at)
                         SELECT ?,provider,model,updated_at FROM ai_settings WHERE id='default'",
                        [owner_id],
                    )
                    .map_err(db_error)?;
            }
            connection
                .execute(
                    "INSERT OR IGNORE INTO schema_migrations(name) VALUES('be_tech_01_ai_user_isolation')",
                    [],
                )
                .map_err(db_error)?;
        }
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS library_skill_state(
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                id TEXT NOT NULL,
                enabled INTEGER NOT NULL,
                content TEXT NOT NULL,
                deleted INTEGER NOT NULL,
                PRIMARY KEY(user_id,id)
            );
            CREATE TABLE IF NOT EXISTS scm_cache(
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                profile_key TEXT NOT NULL,
                section_key TEXT NOT NULL,
                ciphertext TEXT NOT NULL,
                iv TEXT NOT NULL,
                auth_tag TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY(user_id, profile_key, section_key)
            );
            CREATE TABLE IF NOT EXISTS ssh_host_keys(
                vm_id TEXT PRIMARY KEY REFERENCES vms(id) ON DELETE CASCADE,
                fingerprint TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS query_history_conn_idx ON query_history(connection_id, executed_at DESC);
            CREATE TABLE IF NOT EXISTS ai_provider_profiles(
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                label TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT NOT NULL DEFAULT '',
                api_key_encrypted TEXT NOT NULL DEFAULT '',
                api_key_iv TEXT NOT NULL DEFAULT '',
                api_key_auth_tag TEXT NOT NULL DEFAULT '',
                cli_path TEXT NOT NULL DEFAULT '',
                endpoint TEXT NOT NULL DEFAULT '',
                profile_json TEXT NOT NULL DEFAULT '{}',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_ai_profiles_user_provider ON ai_provider_profiles(user_id, provider);
            CREATE TABLE IF NOT EXISTS board_roles(
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                system_prompt TEXT NOT NULL DEFAULT '',
                skill_ids_json TEXT NOT NULL DEFAULT '[]',
                provider_profile_id TEXT REFERENCES ai_provider_profiles(id) ON DELETE SET NULL,
                provider TEXT NOT NULL DEFAULT 'openai',
                model_override TEXT NOT NULL DEFAULT '',
                effort TEXT NOT NULL DEFAULT 'default' CHECK(effort IN ('default','low','medium','high')),
                permission TEXT NOT NULL DEFAULT 'ask' CHECK(permission IN ('read-only','ask','allow-all')),
                execution_mode TEXT NOT NULL DEFAULT 'api_analyze' CHECK(execution_mode IN ('api_analyze','cli_worktree')),
                allowed_mcp_json TEXT NOT NULL DEFAULT '[]',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_board_roles_user ON board_roles(user_id, name);
            CREATE TABLE IF NOT EXISTS boards(
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                project_id TEXT NOT NULL DEFAULT '',
                repo_path TEXT NOT NULL DEFAULT '',
                base_branch TEXT NOT NULL DEFAULT 'main',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_boards_user ON boards(user_id, updated_at DESC);
            CREATE TABLE IF NOT EXISTS board_stages(
                id TEXT PRIMARY KEY,
                board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                position INTEGER NOT NULL,
                role_id TEXT REFERENCES board_roles(id) ON DELETE SET NULL,
                auto_trigger INTEGER NOT NULL DEFAULT 0 CHECK(auto_trigger IN (0,1)),
                requires_approval INTEGER NOT NULL DEFAULT 1 CHECK(requires_approval IN (0,1)),
                handoff_prompt_template TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_board_stages_board_pos ON board_stages(board_id, position);
            CREATE TABLE IF NOT EXISTS board_cards(
                id TEXT PRIMARY KEY,
                board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
                stage_id TEXT NOT NULL REFERENCES board_stages(id) ON DELETE RESTRICT,
                issue_key TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('low','medium','high','urgent')),
                position REAL NOT NULL DEFAULT 0,
                branch_name TEXT NOT NULL DEFAULT '',
                worktree_path TEXT NOT NULL DEFAULT '',
                linked_case_id TEXT NOT NULL DEFAULT '',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(board_id, issue_key)
            );
            CREATE INDEX IF NOT EXISTS idx_board_cards_stage_pos ON board_cards(stage_id, position);
            CREATE TABLE IF NOT EXISTS board_card_runs(
                id TEXT PRIMARY KEY,
                card_id TEXT NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
                stage_id TEXT NOT NULL,
                role_id TEXT,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('queued','running','waiting_approval','completed','failed','cancelled')),
                prompt_snapshot TEXT NOT NULL,
                output_markdown TEXT NOT NULL DEFAULT '',
                diff_patch TEXT NOT NULL DEFAULT '',
                error_message TEXT NOT NULL DEFAULT '',
                started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                completed_at DATETIME
            );
            CREATE INDEX IF NOT EXISTS idx_board_card_runs_card ON board_card_runs(card_id, started_at DESC);"
        ).map_err(db_error)?;
        connection
            .execute_batch(include_str!("notifications/schema.sql"))
            .map_err(db_error)?;
        connection
            .execute(
                "DELETE FROM rust_sessions WHERE expires <= ?",
                [chrono::Utc::now().timestamp()],
            )
            .map_err(db_error)?;
        Ok(Self {
            connection: Mutex::new(connection),
            key,
        })
    }
    pub fn with_connection<T>(
        &self,
        operation: impl FnOnce(&mut Connection) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| AppError::internal("Database lock unavailable"))?;
        operation(&mut connection)
    }
    pub fn query(&self, sql: &str, parameters: &[Value]) -> Result<Vec<Value>, AppError> {
        let values = parameters.iter().map(sql_value).collect::<Vec<_>>();
        self.with_connection(|connection| {
            let mut statement = connection.prepare(sql).map_err(db_error)?;
            let names = statement
                .column_names()
                .map(String::from)
                .collect::<Vec<_>>();
            let rows = statement
                .query_map(params_from_iter(values.iter()), |row| {
                    let mut object = Map::new();
                    for (index, name) in names.iter().enumerate() {
                        let value = match row.get_ref(index)? {
                            ValueRef::Null => Value::Null,
                            ValueRef::Integer(value) => json!(value),
                            ValueRef::Real(value) => json!(value),
                            ValueRef::Text(value) => json!(String::from_utf8_lossy(value)),
                            ValueRef::Blob(value) => json!(STANDARD.encode(value)),
                        };
                        object.insert(name.clone(), value);
                    }
                    Ok(Value::Object(object))
                })
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            Ok(rows)
        })
    }
    pub fn one(&self, sql: &str, parameters: &[Value]) -> Result<Option<Value>, AppError> {
        Ok(self.query(sql, parameters)?.into_iter().next())
    }
    pub fn execute(&self, sql: &str, parameters: &[Value]) -> Result<usize, AppError> {
        let values = parameters.iter().map(sql_value).collect::<Vec<_>>();
        self.with_connection(|connection| {
            connection
                .execute(sql, params_from_iter(values.iter()))
                .map_err(db_error)
        })
    }
    pub fn encrypt(&self, plaintext: &str) -> Result<Encrypted, AppError> {
        let cipher = Aes256Gcm::new_from_slice(&self.key)
            .map_err(|_| AppError::internal("Encryption unavailable"))?;
        let mut nonce = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce);
        let mut encrypted = cipher
            .encrypt(Nonce::from_slice(&nonce), plaintext.as_bytes())
            .map_err(|_| AppError::internal("Encryption failed"))?;
        let tag = encrypted.split_off(encrypted.len() - 16);
        Ok(Encrypted {
            ciphertext: STANDARD.encode(encrypted),
            iv: STANDARD.encode(nonce),
            auth_tag: STANDARD.encode(tag),
        })
    }
    pub fn decrypt(&self, ciphertext: &str, iv: &str, auth_tag: &str) -> Result<String, AppError> {
        let invalid = || AppError::internal("Encrypted credential is invalid");
        let mut encrypted = STANDARD.decode(ciphertext).map_err(|_| invalid())?;
        let nonce = STANDARD.decode(iv).map_err(|_| invalid())?;
        let tag = STANDARD.decode(auth_tag).map_err(|_| invalid())?;
        if nonce.len() != 12 || tag.len() != 16 {
            return Err(invalid());
        }
        encrypted.extend_from_slice(&tag);
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|_| invalid())?;
        let plaintext = cipher
            .decrypt(Nonce::from_slice(&nonce), encrypted.as_slice())
            .map_err(|_| invalid())?;
        String::from_utf8(plaintext).map_err(|_| invalid())
    }
    #[cfg(test)]
    pub fn memory() -> Result<Self, AppError> {
        Self::initialize(Connection::open_in_memory().map_err(db_error)?, [42; 32])
    }
    #[cfg(test)]
    pub fn from_raw_for_test(connection: Connection, key: [u8; 32]) -> Result<Self, AppError> {
        Self::initialize(connection, key)
    }
}

fn sql_value(value: &Value) -> SqlValue {
    match value {
        Value::Null => SqlValue::Null,
        Value::Bool(value) => SqlValue::Integer(i64::from(*value)),
        Value::Number(value) => value
            .as_i64()
            .map(SqlValue::Integer)
            .unwrap_or_else(|| SqlValue::Real(value.as_f64().unwrap_or(0.))),
        Value::String(value) => SqlValue::Text(value.clone()),
        _ => SqlValue::Text(value.to_string()),
    }
}

fn load_key(directory: &Path) -> Result<[u8; 32], AppError> {
    #[cfg(windows)]
    {
        key_identity::load(directory, &key_identity::WindowsVault)
    }
    #[cfg(not(windows))]
    {
        use std::{
            fs::OpenOptions,
            io::{Read, Write},
            os::unix::fs::OpenOptionsExt,
        };
        let file = directory.join("encryption.key");
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&file)
        {
            Ok(mut handle) => {
                let mut key = [0; 32];
                rand::thread_rng().fill_bytes(&mut key);
                handle.write_all(&key).map_err(io_error)?;
                Ok(key)
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::fs::symlink_metadata(&file)
                    .map_err(io_error)?
                    .file_type()
                    .is_symlink()
                {
                    return Err(AppError::internal("Key file cannot be a symlink"));
                }
                let mut bytes = Vec::new();
                std::fs::File::open(file)
                    .map_err(io_error)?
                    .read_to_end(&mut bytes)
                    .map_err(io_error)?;
                bytes
                    .try_into()
                    .map_err(|_| AppError::internal("Stored encryption key is invalid"))
            }
            Err(error) => Err(io_error(error)),
        }
    }
}

pub fn recover_key_reference(directory: &Path, source: &Path) -> Result<(), AppError> {
    #[cfg(windows)]
    {
        key_identity::recover(directory, source, &key_identity::WindowsVault)
    }
    #[cfg(not(windows))]
    {
        let _ = (directory, source);
        Err(AppError::bad_request(
            "Key reference recovery is only required on Windows",
        ))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn chat_runtime_migration_preserves_generic_and_mixed_history() {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        let old_schema = include_str!("schema.sql").replace(
            "  runtime TEXT NOT NULL DEFAULT '' CHECK(runtime IN ('', 'codex-app-server')),\n", ""
        );
        connection.execute_batch(&old_schema).unwrap();
        connection.execute_batch(
            r#"INSERT INTO ai_conversations(id,user_id) VALUES
                ('native','alice'),('mixed','alice'),('blank','alice'),('invalid','alice');
               INSERT INTO ai_chat_messages(user_id,conversation_id,role,content,metadata) VALUES
                ('alice','native','assistant','output','{"runtime":"codex-app-server"}'),
                ('bob','native','assistant','foreign output','{}'),
                ('alice','mixed','assistant','native output','{"runtime":"codex-app-server"}'),
                ('alice','mixed','assistant','plain output','{}'),
                ('alice','invalid','assistant','output','invalid json');"#
        ).unwrap();
        let store = super::Store::initialize(connection, [0; 32]).unwrap();
        let rows = store.query(
            "SELECT id,runtime FROM ai_conversations WHERE user_id='alice' ORDER BY id", &[]
        ).unwrap();
        assert_eq!(rows[0]["runtime"], "");
        assert_eq!(rows[1]["runtime"], "");
        assert_eq!(rows[2]["runtime"], "");
        assert_eq!(rows[3]["id"], "native");
        assert_eq!(rows[3]["runtime"], "codex-app-server");
    }

    use super::*;
    #[test]
    fn credentials_round_trip_and_reject_tampering() -> Result<(), AppError> {
        let store = Store::memory()?;
        for text in ["", "password contoh 🔒"] {
            let value = store.encrypt(text)?;
            assert_eq!(
                store.decrypt(&value.ciphertext, &value.iv, &value.auth_tag)?,
                text
            );
            assert!(
                store
                    .decrypt(&value.ciphertext, &value.iv, &STANDARD.encode([0; 16]))
                    .is_err()
            );
        }
        Ok(())
    }
    #[test]
    fn sqlite_preserves_types_and_bound_values() -> Result<(), AppError> {
        let store = Store::memory()?;
        let row = store
            .one(
                "SELECT ? AS text, ? AS number, ? AS empty",
                &[json!("' ; DROP TABLE users;"), json!(25), Value::Null],
            )?
            .ok_or_else(|| AppError::internal("Missing row"))?;
        assert_eq!(row["number"], 25);
        assert_eq!(row["empty"], Value::Null);
        assert!(store.query("SELECT id FROM users", &[])?.is_empty());
        Ok(())
    }
}
