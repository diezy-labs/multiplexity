use super::{history, settings::text};
use crate::{ApiResult, AppError, AppState, User, pilot::policies};
use axum::{
    Extension, Json,
    extract::{Path, State},
};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Excerpt {
    message_id: i64,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Create {
    excerpt: Option<Excerpt>,
}

fn parent(state: &AppState, user: &str, parent: &str) -> Result<Value, AppError> {
    state
        .db
        .one(
            "SELECT id,title FROM ai_conversations c WHERE c.id=? AND c.user_id=? AND c.archived=0
         AND NOT EXISTS (SELECT 1 FROM ai_side_chats s WHERE s.child_id=c.id)",
            &[json!(parent), json!(user)],
        )?
        .ok_or_else(|| AppError::not_found("Parent conversation is unavailable."))
}

pub(super) fn guard_child(state: &AppState, user: &str, id: &str) -> Result<bool, AppError> {
    if let Some(row) = state.db.one(
        "SELECT parent_id FROM ai_side_chats WHERE child_id=? AND user_id=?",
        &[json!(id), json!(user)],
    )? {
        parent(state, user, text(&row, "parent_id"))?;
        return Ok(true);
    }
    Ok(false)
}

fn detail(state: &AppState, user: &str, id: &str) -> ApiResult {
    let parent_title = parent(state, user, id)?["title"].clone();
    let Some(row) = state.db.one(
        "SELECT child_id,excerpt FROM ai_side_chats WHERE parent_id=? AND user_id=?",
        &[json!(id), json!(user)],
    )?
    else {
        return Ok(Json(
            json!({"parentTitle":parent_title, "conversation":null, "messages":[]}),
        ));
    };
    let child = text(&row, "child_id");
    let conversation = history::conversation(state, user, Some(child))?
        .filter(|conversation| conversation["archived"] == 0)
        .ok_or_else(|| AppError::not_found("Side chat is unavailable."))?;
    Ok(Json(json!({
        "parentTitle":parent_title, "conversation":conversation, "excerpt":row["excerpt"],
        "messages":history::messages(state,user,child)?
    })))
}

pub(super) async fn get(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> ApiResult {
    detail(&state, &user.id, &id)
}

pub(super) async fn create(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(body): Json<Create>,
) -> ApiResult {
    parent(&state, &user.id, &id)?;
    let excerpt = if let Some(excerpt) = body.excerpt {
        let content = excerpt.text.trim();
        if content.is_empty() || content.chars().count() > 4_000 {
            return Err(AppError::bad_request(
                "Select an excerpt of up to 4,000 characters.",
            ));
        }
        let source = state.db.one(
            "SELECT id FROM ai_chat_messages WHERE user_id=? AND conversation_id=? AND id=? AND instr(content,?)>0",
            &[json!(user.id), json!(id), json!(excerpt.message_id), json!(content)],
        )?;
        if source.is_none() {
            return Err(AppError::bad_request(
                "The excerpt does not match the parent message.",
            ));
        }
        policies::redact_for_user(&state, &user.id, content)
    } else {
        String::new()
    };

    state.db.with_connection(|connection| {
        let transaction = connection
            .transaction()
            .map_err(|_| AppError::internal("Cannot open side chat transaction."))?;
        let existing: Option<String> = transaction
            .query_row(
                "SELECT child_id FROM ai_side_chats WHERE parent_id=? AND user_id=?",
                params![id, user.id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| AppError::internal("Cannot look up side chat."))?;
        if existing.is_none() {
            let child = uuid::Uuid::new_v4().to_string();
            let inserted = transaction
                .execute(
                    "INSERT INTO ai_conversations(id,user_id,title,project_id,runtime,updated_at)
                 SELECT ?,c.user_id,'Side chat',c.project_id,c.runtime,?
                 FROM ai_conversations c WHERE c.id=? AND c.user_id=? AND c.archived=0
                 AND NOT EXISTS (SELECT 1 FROM ai_side_chats s WHERE s.child_id=c.id)",
                    params![child, chrono::Utc::now().to_rfc3339(), id, user.id],
                )
                .map_err(|_| AppError::internal("Cannot create side chat."))?;
            if inserted == 0 {
                return Err(AppError::not_found("Parent conversation is unavailable."));
            }
            transaction
                .execute(
                    "INSERT INTO ai_side_chats(parent_id,child_id,user_id,excerpt) VALUES(?,?,?,?)",
                    params![id, child, user.id, excerpt],
                )
                .map_err(|_| AppError::internal("Cannot link side chat."))?;
        }
        transaction
            .commit()
            .map_err(|_| AppError::internal("Cannot save side chat."))?;
        Ok(())
    })?;

    detail(&state, &user.id, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ai::Operation,
        tests::{fixture, request, sign_in, value},
    };
    use axum::http::{Method, StatusCode};

    #[tokio::test]
    async fn side_chat_inherits_runtime_without_copying_history_or_cancelling_another_turn()
    -> Result<(), AppError> {
        let (state, directory) = fixture()?;
        let app = crate::router(state.clone(), directory.path().join("frontend"));
        let cookie = sign_in(&app).await;
        let info = state
            .db
            .one("SELECT id FROM users LIMIT 1", &[])?
            .expect("owner");
        let user = info["id"].as_str().expect("owner ID");
        state.db.execute(
            "INSERT INTO ai_conversations(id,user_id,title,runtime) VALUES
             ('ours',?,'Parent','codex-app-server'),('foreign','someone-else','Foreign','')",
            &[json!(user)],
        )?;
        state.db.execute(
            "INSERT INTO ai_chat_messages(id,user_id,conversation_id,role,content)
             VALUES(1,?,'ours','assistant','Choose only this excerpt and no other text')",
            &[json!(user)],
        )?;
        let side = "/api/ai/conversations/ours/side-chat";
        let turn = Operation::begin_for(&state, user, Some("ours"), false)?;
        let result = value(
            request(
                &app,
                Method::POST,
                side,
                &cookie,
                json!({"excerpt":{"messageId":1,"text":"this excerpt"}}),
            )
            .await,
        )
        .await;
        let child = result["conversation"]["id"].as_str().expect("child ID");
        assert_eq!(result["conversation"]["runtime"], "codex-app-server");
        assert_eq!(result["messages"], json!([]));
        assert_eq!(result["excerpt"], "this excerpt");
        assert_eq!(history::list(&state, user)?.len(), 1);
        let repeated = value(request(&app, Method::POST, side, &cookie, json!({})).await).await;
        assert_eq!(repeated["conversation"]["id"], child);
        assert!(Operation::begin_for(&state, user, Some(child), true).is_err());
        let child_stop = format!("/api/ai/chat/cancel?conversation={child}");
        assert_eq!(
            value(request(&app, Method::POST, &child_stop, &cookie, Value::Null).await).await["cancelled"],
            false
        );
        assert!(!turn.cancel.is_cancelled());
        drop(turn);

        let side_turn = Operation::begin_for(&state, user, Some(child), true)?;
        for uri in [
            "/api/ai/chat/cancel",
            "/api/ai/chat/cancel?conversation=ours",
        ] {
            assert_eq!(
                value(request(&app, Method::POST, uri, &cookie, Value::Null).await).await["cancelled"],
                false
            );
        }
        assert!(!side_turn.cancel.is_cancelled());
        assert_eq!(
            value(request(&app, Method::POST, &child_stop, &cookie, Value::Null).await).await["cancelled"],
            true
        );
        assert!(side_turn.cancel.is_cancelled());
        drop(side_turn);

        assert_eq!(
            request(
                &app,
                Method::POST,
                "/api/ai/conversations/foreign/side-chat",
                &cookie,
                json!({})
            )
            .await
            .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            request(
                &app,
                Method::POST,
                side,
                &cookie,
                json!({"excerpt":{"messageId":1,"text":"fabricated"}})
            )
            .await
            .status(),
            StatusCode::BAD_REQUEST
        );
        state.db.execute(
            "UPDATE ai_conversations SET archived=1 WHERE id='ours'",
            &[],
        )?;
        assert_eq!(
            request(&app, Method::GET, side, &cookie, Value::Null)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        assert!(guard_child(&state, user, child).is_err());
        assert_eq!(
            request(
                &app,
                Method::DELETE,
                "/api/ai/conversations?id=ours",
                &cookie,
                Value::Null
            )
            .await
            .status(),
            StatusCode::OK
        );
        assert!(history::conversation(&state, user, Some(child))?.is_none());
        Ok(())
    }
}
