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
