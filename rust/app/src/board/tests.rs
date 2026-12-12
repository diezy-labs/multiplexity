use crate::{
    AppError, router,
    tests::{fixture, request, sign_in, value},
};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use std::process::Command;

#[tokio::test]
async fn board_roles_profiles_isolation_and_approval_gate() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;

    // 1. Library reports work-board ready=true and disabled by default
    let lib = value(request(&app, Method::GET, "/api/library/apps", &cookie, Value::Null).await).await;
    assert_eq!(lib["apps"]["work-board"]["ready"], true);
    assert_eq!(lib["apps"]["work-board"]["enabled"], false);

    // 2. Encrypted AI provider profiles are saved and never leak secrets
    let prof_res = request(
        &app,
        Method::POST,
        "/api/ai/profiles",
        &cookie,
        json!({
            "label": "Claude Reviewer Profile",
            "provider": "claude",
            "model": "claude-sonnet-4-20250514",
            "apiKey": "sk-ant-secret-fixture-12345"
        }),
    )
    .await;
    assert_eq!(prof_res.status(), StatusCode::OK);
    let prof_json = value(prof_res).await;
    let profile_id = prof_json["profile"]["id"].as_str().unwrap().to_owned();
    assert_eq!(prof_json["profile"]["hasKey"], true);
    assert!(!prof_json.to_string().contains("sk-ant-secret-fixture-12345"));

    // 3. Default roles are seeded and customizable per-provider
    let roles_json = value(request(&app, Method::GET, "/api/board-roles", &cookie, Value::Null).await).await;
    let roles = roles_json["roles"].as_array().unwrap();
    assert_eq!(roles.len(), 4);
    let reviewer_id = roles
        .iter()
        .find(|r| r["name"] == "Code Reviewer")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let patch_role = request(
        &app,
        Method::PATCH,
        &format!("/api/board-roles/{reviewer_id}"),
        &cookie,
        json!({
            "provider": "claude",
            "providerProfileId": profile_id,
            "modelOverride": "claude-sonnet-4-20250514"
        }),
    )
    .await;
    assert_eq!(patch_role.status(), StatusCode::OK);
    let patched = value(patch_role).await;
    assert_eq!(patched["role"]["provider"], "claude");
    assert_eq!(patched["role"]["providerProfileId"], profile_id);

    // 4. Create a board -> 4 stages bound to roles -> create card
    let board_json = value(
        request(
            &app,
            Method::POST,
            "/api/boards",
            &cookie,
            json!({ "name": "Sprint Workflow" }),
        )
        .await,
    )
    .await;
    let board_id = board_json["board"]["id"].as_str().unwrap().to_owned();
    let stages = board_json["stages"].as_array().unwrap();
    assert_eq!(stages.len(), 4);
    let stage0 = stages[0]["id"].as_str().unwrap().to_owned();
    let stage1 = stages[1]["id"].as_str().unwrap().to_owned();

    let card_json = value(
        request(
            &app,
            Method::POST,
            &format!("/api/boards/{board_id}/cards"),
            &cookie,
            json!({ "title": "Implement Board Auth Guard", "priority": "high" }),
        )
        .await,
    )
    .await;
    let card_id = card_json["card"]["id"].as_str().unwrap().to_owned();
    assert_eq!(card_json["card"]["stage_id"], stage0);

    // 5. Simulate waiting_approval run blocks transition until approved
    let run_id = "run-fixture-1";
    state.db.execute(
        "INSERT INTO board_card_runs(id,card_id,stage_id,role_id,provider,model,status,prompt_snapshot,output_markdown)
         VALUES(?,?,?,?,?,?,'waiting_approval','prompt','spec ready')",
        &[json!(run_id), json!(card_id), json!(stage0), json!(reviewer_id), json!("claude"), json!("claude-sonnet-4-20250514")],
    )?;

    let blocked = request(
        &app,
        Method::POST,
        &format!("/api/board-cards/{card_id}/transition"),
        &cookie,
        json!({ "targetStageId": stage1 }),
    )
    .await;
    assert_eq!(blocked.status(), StatusCode::CONFLICT);

    let approved = request(
        &app,
        Method::POST,
        &format!("/api/board-runs/{run_id}/approve"),
        &cookie,
        Value::Null,
    )
    .await;
    assert_eq!(approved.status(), StatusCode::OK);

    let moved = request(
        &app,
        Method::POST,
        &format!("/api/board-cards/{card_id}/transition"),
        &cookie,
        json!({ "targetStageId": stage1 }),
    )
    .await;
    assert_eq!(moved.status(), StatusCode::OK);
    assert_eq!(value(moved).await["card"]["stage_id"], stage1);

    Ok(())
}

#[tokio::test]
async fn worktree_isolation_creates_branch_and_captures_diff() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let repo_dir = dir.path().join("sample-repo");
    std::fs::create_dir_all(&repo_dir).unwrap();
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .arg("-C")
            .arg(&repo_dir)
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&out.stderr));
    };
    run(&["init"]);
    run(&["config", "user.email", "test@example.local"]);
    run(&["config", "user.name", "Tester"]);
    std::fs::write(repo_dir.join("README.md"), "hello\n").unwrap();
    run(&["add", "README.md"]);
    run(&["commit", "-m", "init"]);

    let (branch, wt_path) = super::worktree::ensure_card_worktree(
        &state,
        "board-1",
        "card-1",
        repo_dir.to_str().unwrap(),
        "main",
        "WRK-1",
    )?;
    assert_eq!(branch, "board/wrk-1");
    assert!(wt_path.join("README.md").is_file());

    std::fs::write(wt_path.join("README.md"), "hello board\n").unwrap();
    let diff = super::worktree::capture_worktree_diff(&wt_path);
    assert!(diff.contains("hello board"));

    super::worktree::remove_card_worktree(
        repo_dir.to_str().unwrap(),
        wt_path.to_str().unwrap(),
    );
    assert!(!wt_path.exists());
    Ok(())
}

fn issue_user_cookie(state: &crate::AppState, user_id: &str, username: &str) -> Result<String, AppError> {
    state.db.execute(
        "INSERT INTO users(id,username,password_hash) VALUES(?,?,'fixture-hash')",
        &[json!(user_id), json!(username)],
    )?;
    let token = crate::auth::random_token();
    state.db.execute(
        "INSERT INTO rust_sessions(token_hash,user_id,expires) VALUES(?,?,?)",
        &[
            json!(crate::auth::hash(&token)),
            json!(user_id),
            json!(chrono::Utc::now().timestamp() + 3600),
        ],
    )?;
    Ok(format!("next-auth.session-token={token}"))
}

#[tokio::test]
async fn card_keys_stage_deletions_profile_guards_and_bola_isolation() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie_a = sign_in(&app).await;
    let user_a_id = state
        .db
        .one("SELECT id FROM users WHERE username='testuser'", &[])?
        .and_then(|row| row["id"].as_str().map(str::to_owned))
        .unwrap();
    let cookie_b = issue_user_cookie(&state, "user-b-fixture", "userb")?;

    // Profile validation parity checks
    assert_eq!(
        request(
            &app,
            Method::POST,
            "/api/ai/profiles",
            &cookie_a,
            json!({ "label": "Bad Codex", "provider": "codex", "model": "gpt-5.4", "apiKey": "sk-1234567890" })
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        request(
            &app,
            Method::POST,
            "/api/ai/profiles",
            &cookie_a,
            json!({ "label": "Short Key", "provider": "openai", "model": "gpt-4o", "apiKey": "short" })
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        request(
            &app,
            Method::POST,
            "/api/ai/profiles",
            &cookie_a,
            json!({ "label": "Missing URL", "provider": "custom", "model": "llama3" })
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );

    let prof_a = value(
        request(
            &app,
            Method::POST,
            "/api/ai/profiles",
            &cookie_a,
            json!({ "label": "Team OpenAI", "provider": "openai", "model": "gpt-4o", "apiKey": "sk-valid-key-12345" }),
        )
        .await,
    )
    .await;
    let prof_a_id = prof_a["profile"]["id"].as_str().unwrap().to_owned();

    let role_a = value(
        request(
            &app,
            Method::POST,
            "/api/board-roles",
            &cookie_a,
            json!({
                "name": "User A Role",
                "provider": "openai",
                "providerProfileId": prof_a_id
            }),
        )
        .await,
    )
    .await;
    let role_a_id = role_a["role"]["id"].as_str().unwrap().to_owned();

    let board_a = value(
        request(
            &app,
            Method::POST,
            "/api/boards",
            &cookie_a,
            json!({ "name": "Alpha Board" }),
        )
        .await,
    )
    .await;
    let board_id = board_a["board"]["id"].as_str().unwrap().to_owned();
    let stages = board_a["stages"].as_array().unwrap().clone();
    let stage0 = stages[0]["id"].as_str().unwrap().to_owned();
    let stage1 = stages[1]["id"].as_str().unwrap().to_owned();

    // Evidence case ownership validation on card create/update
    state.db.execute(
        "INSERT INTO evidence_cases(id,user_id,title) VALUES('case-a',?, 'Checkout Timeout')",
        &[json!(user_a_id)],
    )?;
    state.db.execute(
        "INSERT INTO evidence_cases(id,user_id,title) VALUES('case-b','user-b-fixture','Other Incident')",
        &[],
    )?;
    assert_eq!(
        request(
            &app,
            Method::POST,
            &format!("/api/boards/{board_id}/cards"),
            &cookie_a,
            json!({ "title": "Foreign Case", "linkedCaseId": "case-b" }),
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );

    let c1 = value(
        request(
            &app,
            Method::POST,
            &format!("/api/boards/{board_id}/cards"),
            &cookie_a,
            json!({ "title": "Card One", "linkedCaseId": "case-a" }),
        )
        .await,
    )
    .await;
    let c2 = value(
        request(
            &app,
            Method::POST,
            &format!("/api/boards/{board_id}/cards"),
            &cookie_a,
            json!({ "title": "Card Two" }),
        )
        .await,
    )
    .await;
    let c3 = value(
        request(
            &app,
            Method::POST,
            &format!("/api/boards/{board_id}/cards"),
            &cookie_a,
            json!({ "title": "Card Three" }),
        )
        .await,
    )
    .await;
    assert_eq!(c1["card"]["issue_key"], "WRK-1");
    assert_eq!(c1["card"]["linked_case_id"], "case-a");
    assert_eq!(c2["card"]["issue_key"], "WRK-2");
    assert_eq!(c3["card"]["issue_key"], "WRK-3");

    let c1_id = c1["card"]["id"].as_str().unwrap().to_owned();
    let c2_id = c2["card"]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        request(
            &app,
            Method::PATCH,
            &format!("/api/board-cards/{c1_id}"),
            &cookie_a,
            json!({ "linkedCaseId": "case-b" }),
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );

    // Deleting middle card must not cause WRK-3 collision on next create
    assert_eq!(
        request(
            &app,
            Method::DELETE,
            &format!("/api/board-cards/{c2_id}"),
            &cookie_a,
            Value::Null,
        )
        .await
        .status(),
        StatusCode::OK
    );
    let c4 = value(
        request(
            &app,
            Method::POST,
            &format!("/api/boards/{board_id}/cards"),
            &cookie_a,
            json!({ "title": "Card Four" }),
        )
        .await,
    )
    .await;
    assert_eq!(c4["card"]["issue_key"], "WRK-4");

    // Stage deletion: conflict if occupied, succeeds if omitted stage is empty
    let occupied_res = request(
        &app,
        Method::PUT,
        &format!("/api/boards/{board_id}/stages"),
        &cookie_a,
        json!({
            "stages": [{ "id": stage1, "name": "Build", "roleId": null, "autoTrigger": false, "requiresApproval": false, "handoffPromptTemplate": "" }]
        }),
    )
    .await;
    assert_eq!(occupied_res.status(), StatusCode::CONFLICT);

    let trimmed = value(
        request(
            &app,
            Method::PUT,
            &format!("/api/boards/{board_id}/stages"),
            &cookie_a,
            json!({
                "stages": [
                    { "id": stage0, "name": "Triage", "roleId": role_a_id, "autoTrigger": false, "requiresApproval": false, "handoffPromptTemplate": "" },
                    { "id": stage1, "name": "Build", "roleId": null, "autoTrigger": false, "requiresApproval": false, "handoffPromptTemplate": "" }
                ]
            }),
        )
        .await,
    )
    .await;
    assert_eq!(trimmed["stages"].as_array().unwrap().len(), 2);

    // Insert synthetic run on User A's card to verify BOLA on run endpoints
    let run_id = "run-bola-check";
    state.db.execute(
        "INSERT INTO board_card_runs(id,card_id,stage_id,role_id,provider,model,status,prompt_snapshot)
         VALUES(?,?,?,?,?,?,'waiting_approval','prompt')",
        &[json!(run_id), json!(c1_id), json!(stage0), json!(role_a_id), json!("openai"), json!("gpt-4o")],
    )?;

    // User B list views must not leak User A data
    assert_eq!(
        value(request(&app, Method::GET, "/api/boards", &cookie_b, Value::Null).await).await["boards"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(
        value(request(&app, Method::GET, "/api/ai/profiles", &cookie_b, Value::Null).await).await["profiles"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    let roles_b = value(request(&app, Method::GET, "/api/board-roles", &cookie_b, Value::Null).await)
        .await["roles"]
        .as_array()
        .unwrap()
        .clone();
    assert_eq!(roles_b.len(), 4);
    assert!(!roles_b.iter().any(|r| r["id"] == role_a_id));

    // User B direct access to User A objects must return 404
    for (method, path, body) in [
        (Method::GET, format!("/api/boards/{board_id}"), Value::Null),
        (Method::PATCH, format!("/api/boards/{board_id}"), json!({ "name": "Hijack" })),
        (Method::DELETE, format!("/api/boards/{board_id}"), Value::Null),
        (Method::PUT, format!("/api/boards/{board_id}/stages"), json!({ "stages": [] })),
        (Method::POST, format!("/api/boards/{board_id}/cards"), json!({ "title": "Hijack" })),
        (Method::PATCH, format!("/api/board-cards/{c1_id}"), json!({ "title": "Hijack" })),
        (Method::DELETE, format!("/api/board-cards/{c1_id}"), Value::Null),
        (Method::POST, format!("/api/board-cards/{c1_id}/transition"), json!({ "targetStageId": stage1 })),
        (Method::POST, format!("/api/board-cards/{c1_id}/run"), json!({ "instruction": "" })),
        (Method::POST, format!("/api/board-runs/{run_id}/approve"), Value::Null),
        (Method::POST, format!("/api/board-runs/{run_id}/cancel"), Value::Null),
        (Method::PATCH, format!("/api/board-roles/{role_a_id}"), json!({ "name": "Hijack" })),
        (Method::DELETE, format!("/api/board-roles/{role_a_id}"), Value::Null),
        (Method::DELETE, format!("/api/ai/profiles/{prof_a_id}"), Value::Null),
    ] {
        assert_eq!(
            request(&app, method.clone(), &path, &cookie_b, body).await.status(),
            StatusCode::NOT_FOUND,
            "expected BOLA 404 for {method} {path}"
        );
    }

    Ok(())
}

#[tokio::test]
async fn board_roles_reject_allow_all_for_cli_providers() -> Result<(), AppError> {
    let (state, dir) = fixture()?;
    let app = router(state, dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let create = |provider: &str, permission: &str| json!({ "name": "R", "provider": provider, "permission": permission });
    // Same rule as Chat: CLI providers never get the sandbox bypass.
    for provider in ["codex", "kiro", "antigravity"] {
        let res = request(&app, Method::POST, "/api/board-roles", &cookie, create(provider, "allow-all")).await;
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{provider}");
        let body = value(res).await;
        assert!(body["error"].as_str().unwrap_or("").contains("Allow All"));
    }
    let ok = request(&app, Method::POST, "/api/board-roles", &cookie, create("codex", "ask")).await;
    assert_eq!(ok.status(), StatusCode::OK);
    let api = request(&app, Method::POST, "/api/board-roles", &cookie, create("openai", "allow-all")).await;
    assert_eq!(api.status(), StatusCode::OK, "API providers keep their existing behaviour");
    let role_id = value(ok).await["role"]["id"].as_str().unwrap_or("").to_owned();
    let patch = request(&app, Method::PATCH, &format!("/api/board-roles/{role_id}"), &cookie, json!({ "permission": "allow-all" })).await;
    assert_eq!(patch.status(), StatusCode::FORBIDDEN);
    Ok(())
}

#[tokio::test]
async fn board_run_outcomes_notify_per_ruling_and_stay_generic() -> Result<(), AppError> {
    use super::runner::{RunRef, record_outcome};
    use tokio_util::sync::CancellationToken;

    let (state, dir) = fixture()?;
    let app = router(state.clone(), dir.path().to_owned());
    let cookie = sign_in(&app).await;
    let user_id = state.db.one("SELECT id FROM users WHERE username='testuser'", &[])?.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    state.db.execute(
        "INSERT INTO users(id,username,password_hash) VALUES('other-user-id','other','fixture-hash')",
        &[],
    )?;
    let board = value(request(&app, Method::POST, "/api/boards", &cookie, json!({"name": "Notify"})).await).await;
    let board_id = board["board"]["id"].as_str().unwrap().to_owned();
    let stage = board["stages"][0]["id"].as_str().unwrap().to_owned();
    let card = value(
        request(&app, Method::POST, &format!("/api/boards/{board_id}/cards"), &cookie, json!({"title": "Card"})).await,
    )
    .await;
    let card_id = card["card"]["id"].as_str().unwrap().to_owned();
    let role_id = state.db.one("SELECT id FROM board_roles LIMIT 1", &[])?.unwrap()["id"].as_str().unwrap().to_owned();
    let timed_out = tokio::time::timeout(std::time::Duration::from_millis(1), std::future::pending::<Result<String, AppError>>())
        .await
        .unwrap_err();

    let live = CancellationToken::new();
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let cases = vec![
        ("run-wait", Ok(Ok("TOP SECRET OUTPUT".into())), true, &live),
        ("run-done", Ok(Ok("TOP SECRET OUTPUT".into())), false, &live),
        ("run-fail", Ok(Err(AppError::bad_request("TOP SECRET ERROR"))), true, &live),
        ("run-cancel", Ok(Err(AppError::bad_request("Request cancelled."))), true, &cancelled),
        ("run-timeout", Err(timed_out), true, &live),
    ];
    for (run_id, outcome, requires_approval, cancel) in cases {
        state.db.execute(
            "INSERT INTO board_card_runs(id,card_id,stage_id,role_id,provider,model,status,prompt_snapshot)
             VALUES(?,?,?,?,'claude','m','running','p')",
            &[json!(run_id), json!(card_id), json!(stage), json!(role_id)],
        )?;
        record_outcome(
            &state,
            RunRef { user_id: &user_id, card_id: &card_id, run_id },
            outcome,
            requires_approval,
            cancel,
            "",
        );
    }

    let rows = state.db.query(
        "SELECT event_type,severity,source_id,target_url,title,body FROM notifications WHERE user_id=? AND category='board' ORDER BY seq",
        &[json!(user_id)],
    )?;
    let got: Vec<(&str, &str, &str)> = rows
        .iter()
        .map(|r| (r["event_type"].as_str().unwrap(), r["severity"].as_str().unwrap(), r["source_id"].as_str().unwrap()))
        .collect();
    assert_eq!(
        got,
        vec![
            ("board.run.waiting_approval", "warning", "run-wait"),
            ("board.run.completed", "success", "run-done"),
            ("board.run.failed", "critical", "run-fail"),
            ("board.run.failed", "critical", "run-timeout"),
        ]
    );
    // The link survives the redact allowlist; the cancelled run has no row at all.
    assert_eq!(rows[0]["target_url"], format!("/board?card={card_id}&run=run-wait"));
    let all = serde_json::to_string(&rows).unwrap();
    assert!(!all.contains("TOP SECRET") && !all.contains("Card"));
    let status = |id: &str| state.db.one("SELECT status FROM board_card_runs WHERE id=?", &[json!(id)]).unwrap().unwrap()["status"].clone();
    assert_eq!(status("run-cancel"), "cancelled");
    assert_eq!(status("run-timeout"), "failed");
    // BOLA: another account sees nothing, and the API list shows only the owner's rows.
    let other: i64 = state.db.one("SELECT COUNT(*) AS n FROM notifications WHERE user_id='other-user-id'", &[])?.unwrap()["n"].as_i64().unwrap();
    assert_eq!(other, 0);
    let list = value(request(&app, Method::GET, "/api/notifications", &cookie, Value::Null).await).await;
    assert_eq!(list["notifications"].as_array().unwrap().len(), 4);
    Ok(())
}
