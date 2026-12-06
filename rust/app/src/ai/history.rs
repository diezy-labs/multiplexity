use super::settings::text;
use crate::{AppError, AppState};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

const CONVERSATIONS: &str =
    "SELECT id,title,archived,project_id,pinned,updated_at,runtime,
     CASE WHEN runtime='codex-app-server' THEN (
        SELECT CASE WHEN json_valid(m.metadata) THEN
                 CASE WHEN length(json_extract(m.metadata,'$.nativeSession.threadId')) > 0
                       AND json_extract(m.metadata,'$.nativeSession.caseId') = ''
                      THEN json_extract(m.metadata,'$.nativeSession.model') END
            END
        FROM ai_chat_messages m
        WHERE m.user_id=c.user_id AND m.conversation_id=c.id AND m.role='assistant'
        ORDER BY m.id DESC LIMIT 1
     ) END AS resume_model
     FROM ai_conversations c WHERE user_id=?";

pub fn conversation(
    state: &AppState,
    user: &str,
    id: Option<&str>,
) -> Result<Option<Value>, AppError> {
    if let Some(id) = id {
        state.db.one(&format!("{CONVERSATIONS} AND id=?"), &[json!(user), json!(id)])
    } else {
        latest(state, user, None)
    }
}

pub fn latest(
    state: &AppState,
    user: &str,
    runtime: Option<&str>,
) -> Result<Option<Value>, AppError> {
    state.db.one(
        &format!("{CONVERSATIONS} AND archived=0 AND (? IS NULL OR runtime=?)
                 AND NOT EXISTS (SELECT 1 FROM ai_side_chats s WHERE s.child_id=c.id)
                 ORDER BY pinned DESC,updated_at DESC,rowid DESC LIMIT 1"),
        &[json!(user), json!(runtime), json!(runtime)],
    )
}

pub fn list(state: &AppState, user: &str) -> Result<Vec<Value>, AppError> {
    state.db.query(
        &format!("{CONVERSATIONS} AND NOT EXISTS (SELECT 1 FROM ai_side_chats s WHERE s.child_id=c.id)
                 ORDER BY pinned DESC,updated_at DESC,rowid DESC"),
        &[json!(user)],
    )
}

pub fn create_in_project(
    state: &AppState,
    user: &str,
    title: &str,
    project_id: &str,
    runtime: &str,
) -> Result<Value, AppError> {
    let id = uuid::Uuid::new_v4().to_string();
    state.db.execute(
        "INSERT INTO ai_conversations(id,user_id,title,project_id,runtime,pinned,updated_at)
         VALUES(?,?,?,?,?,0,?)",
        &[
            json!(id),
            json!(user),
            json!(title),
            json!(project_id),
            json!(runtime),
            json!(chrono::Utc::now().to_rfc3339()),
        ],
    )?;
    conversation(state, user, Some(&id))?
        .ok_or_else(|| AppError::internal("Failed to create conversation."))
}
pub fn fork(state: &AppState, user: &str, id: &str) -> Result<Value, AppError> {
    let source = conversation(state, user, Some(id))?
        .ok_or_else(|| AppError::not_found("Conversation not found."))?;
    let base_title = text(&source, "title");
    let fork_title: String = format!("{base_title} (Fork)").chars().take(120).collect();
    let project_id = text(&source, "project_id");
    let created = create_in_project(state, user, &fork_title, project_id, text(&source, "runtime"))?;
    let new_id = text(&created, "id").to_owned();
    let rows = state.db.query(
        "SELECT role,content,created_at,metadata FROM ai_chat_messages WHERE user_id=? AND conversation_id=? ORDER BY id ASC",
        &[json!(user), json!(id)],
    )?;
    for row in rows {
        state.db.execute(
            "INSERT INTO ai_chat_messages(user_id,role,content,created_at,conversation_id,metadata) VALUES(?,?,?,?,?,json_remove(?, '$.nativeSession'))",
            &[
                json!(user),
                row["role"].clone(),
                row["content"].clone(),
                row["created_at"].clone(),
                json!(new_id),
                row["metadata"].clone(),
            ],
        )?;
    }
    Ok(created)
}
pub fn messages(state: &AppState, user: &str, id: &str) -> Result<Vec<Value>, AppError> {
    let rows=state.db.query("SELECT id,role,content,created_at,metadata FROM (SELECT * FROM ai_chat_messages WHERE user_id=? AND conversation_id=? ORDER BY id DESC LIMIT 100) ORDER BY id",&[json!(user),json!(id)])?;
    rows.into_iter()
        .map(|mut row| {
            let metadata: Value =
                serde_json::from_str(text(&row, "metadata")).unwrap_or_else(|_| json!({}));
            row.as_object_mut().map(|map| map.remove("metadata"));
            if let Some(metadata) = metadata.as_object() {
                for (key, value) in metadata {
                    if !matches!(
                        key.as_str(),
                        "id" | "role" | "content" | "created_at" | "nativeSession"
                    ) {
                        row[key] = value.clone();
                    }
                }
            }
            if !text(&row, "created_at").contains('T') {
                row["created_at"] =
                    json!(format!("{}Z", text(&row, "created_at").replace(' ', "T")));
            }
            Ok(row)
        })
        .collect()
}
pub fn model_history(
    state: &AppState,
    user: &str,
    id: &str,
    selected: &[Value],
    before: i64,
) -> Result<Vec<Value>, AppError> {
    let rows=state.db.query("SELECT id,role,content,metadata FROM (SELECT * FROM ai_chat_messages WHERE user_id=? AND conversation_id=? AND id<? ORDER BY id DESC LIMIT 100) ORDER BY id",&[json!(user),json!(id),json!(before)])?;
    let root = |row: &Value| -> i64 {
        serde_json::from_str::<Value>(text(row, "metadata"))
            .ok()
            .and_then(|v| v["variantOf"].as_i64())
            .unwrap_or_else(|| row["id"].as_i64().unwrap_or(0))
    };
    let mut answers = HashMap::new();
    for row in &rows {
        if text(row, "role") == "assistant" {
            answers.insert(root(row), row);
        }
    }
    for selected in selected {
        let row = rows
            .iter()
            .find(|row| row["id"] == *selected && text(row, "role") == "assistant")
            .ok_or_else(|| {
                AppError::bad_request("Context version unavailable. Reload the conversation.")
            })?;
        answers.insert(root(row), row);
    }
    let mut seen = HashSet::new();
    let mut output = Vec::new();
    for row in &rows {
        if text(row, "role") == "user" {
            output.push(json!({"role":"user","content":row["content"]}));
        } else {
            let key = root(row);
            if seen.insert(key)
                && let Some(answer) = answers.get(&key)
            {
                output.push(json!({"role":"assistant","content":answer["content"]}));
            }
        }
    }
    Ok(output
        .into_iter()
        .rev()
        .take(20)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect())
}
pub fn regeneration(
    state: &AppState,
    user: &str,
    id: &str,
    message_id: i64,
) -> Result<(Value, Vec<Value>), AppError> {
    let selected=state.db.one("SELECT id,metadata FROM ai_chat_messages WHERE user_id=? AND conversation_id=? AND id=? AND role='assistant'",&[json!(user),json!(id),json!(message_id)])?.ok_or_else(||AppError::not_found("Reply not found."))?;
    let selected_meta: Value =
        serde_json::from_str(text(&selected, "metadata")).unwrap_or_else(|_| json!({}));
    let root = if let Some(root) = selected_meta["variantOf"].as_i64() {
        state.db.one("SELECT id,metadata FROM ai_chat_messages WHERE user_id=? AND conversation_id=? AND id=? AND role='assistant'",&[json!(user),json!(id),json!(root)])?.ok_or_else(||AppError::not_found("Original reply not found."))?
    } else {
        selected
    };
    let metadata: Value =
        serde_json::from_str(text(&root, "metadata")).unwrap_or_else(|_| json!({}));
    if metadata["attachments"]
        .as_array()
        .is_some_and(|items| !items.is_empty())
    {
        return Err(AppError::bad_request(
            "Reattach the file as a new message to repeat analysis.",
        ));
    }
    let prompt=state.db.one("SELECT id,content FROM ai_chat_messages WHERE user_id=? AND conversation_id=? AND id<? AND role='user' ORDER BY id DESC LIMIT 1",&[json!(user),json!(id),root["id"].clone()])?.ok_or_else(||AppError::not_found("Original message not found."))?;
    let history = model_history(state, user, id, &[], prompt["id"].as_i64().unwrap_or(0))?;
    Ok((
        json!({"message":prompt["content"],"variantOf":root["id"],"sources":metadata.get("contextSources").cloned().unwrap_or_else(||json!([])),"skill":metadata.get("skill").cloned().unwrap_or_else(||json!("")),"diagnostic":metadata.get("diagnostic").cloned().unwrap_or_else(||json!("logs")),"includeResources":metadata["includeResources"]==true}),
        history,
    ))
}

pub fn take_native_thread(
    state: &AppState,
    user: &str,
    conversation: &str,
    model: &str,
    case_id: &str,
) -> Result<Option<String>, AppError> {
    let Some(row) = state.db.one(
        "SELECT id, metadata FROM ai_chat_messages
         WHERE user_id=? AND conversation_id=? AND role='assistant' ORDER BY id DESC LIMIT 1",
        &[json!(user), json!(conversation)],
    )?
    else {
        return Ok(None);
    };
    let metadata: Value = serde_json::from_str(text(&row, "metadata")).unwrap_or_default();
    let session = &metadata["nativeSession"];
    let id = text(session, "threadId");
    if id.is_empty() || session["model"] != model || session["caseId"] != case_id {
        return Ok(None);
    }
    // A cancelled or failed turn may have reached the provider's transcript.
    // Only a successfully committed turn can publish the next resumable pointer.
    state.db.execute(
        "UPDATE ai_chat_messages SET metadata=json_remove(metadata,'$.nativeSession')
         WHERE user_id=? AND conversation_id=? AND id=?",
        &[json!(user), json!(conversation), row["id"].clone()],
    )?;
    Ok(Some(id.to_owned()))
}
