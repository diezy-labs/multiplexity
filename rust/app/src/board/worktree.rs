use crate::{
    AppError, AppState,
    pilot::git_apply::{run_git, validate_repo_root, validate_repo_root_for_user},
};
use std::path::{Path, PathBuf};

const MAX_DIFF_BYTES: usize = 128 * 1024;

fn safe_segment(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .take(64)
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn valid_branch_name(raw: &str) -> Result<String, AppError> {
    let branch = raw.trim();
    if branch.is_empty()
        || branch.len() > 120
        || branch.starts_with('-')
        || branch.contains("..")
        || !branch
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_.-".contains(&b))
    {
        return Err(AppError::bad_request("Invalid base branch name."));
    }
    Ok(branch.to_owned())
}

fn ensure_non_symlink_dir(path: &Path) -> Result<(), AppError> {
    std::fs::create_dir_all(path)
        .map_err(|_| AppError::internal("Failed to create board worktree directory."))?;
    if std::fs::symlink_metadata(path)
        .map_err(|_| AppError::internal("Failed to inspect worktree directory."))?
        .file_type()
        .is_symlink()
    {
        return Err(AppError::bad_request("Worktree directory cannot be a symlink."));
    }
    Ok(())
}

/// Ensure an isolated git worktree and branch exist for a board card.
pub(crate) fn ensure_card_worktree(
    state: &AppState,
    board_id: &str,
    card_id: &str,
    repo_path: &str,
    base_branch: &str,
    issue_key: &str,
) -> Result<(String, PathBuf), AppError> {
    let root = if let Ok(Some(board_row)) =
        state.db.one("SELECT user_id FROM boards WHERE id=?", &[serde_json::json!(board_id)])
        && let Some(uid) = board_row["user_id"].as_str()
    {
        validate_repo_root_for_user(state, uid, repo_path)?
    } else {
        validate_repo_root(repo_path)?
    };
    let base = valid_branch_name(base_branch)?;
    let branch_name = format!("board/{}", safe_segment(issue_key, "card").to_ascii_lowercase());
    let base_dir = state
        .data_dir
        .join("board-worktrees")
        .join(safe_segment(board_id, "board"));
    ensure_non_symlink_dir(&base_dir)?;
    let wt_path = base_dir.join(safe_segment(card_id, "card"));
    if wt_path.join(".git").exists() {
        return Ok((branch_name, wt_path));
    }

    let wt_str = wt_path.to_string_lossy().to_string();
    let branch_exists = run_git(&root, &["rev-parse", "--verify", &branch_name]).is_ok();
    if branch_exists {
        run_git(&root, &["worktree", "add", &wt_str, &branch_name])?;
    } else {
        let start_point = if run_git(&root, &["rev-parse", "--verify", &base]).is_ok() {
            base.as_str()
        } else {
            "HEAD"
        };
        run_git(
            &root,
            &["worktree", "add", "-b", &branch_name, &wt_str, start_point],
        )?;
    }
    Ok((branch_name, wt_path))
}

/// Capture uncommitted status and unified diff inside a card worktree (bounded).
pub(crate) fn capture_worktree_diff(worktree_path: &Path) -> String {
    if !worktree_path.is_dir() {
        return String::new();
    }
    let status = run_git(worktree_path, &["status", "--short"]).unwrap_or_default();
    let diff = run_git(worktree_path, &["diff", "HEAD"]).unwrap_or_default();
    let combined = if status.is_empty() && diff.is_empty() {
        String::new()
    } else if diff.is_empty() {
        format!("# Working tree status\n{status}")
    } else {
        format!("# Working tree status\n{status}\n\n{diff}")
    };
    combined.chars().take(MAX_DIFF_BYTES).collect()
}

/// Safely remove a card's isolated git worktree if it exists.
pub(crate) fn remove_card_worktree(repo_path: &str, worktree_path: &str) {
    if repo_path.trim().is_empty() || worktree_path.trim().is_empty() {
        return;
    }
    let wt = PathBuf::from(worktree_path);
    if !wt.exists() {
        return;
    }
    if let Ok(root) = validate_repo_root(repo_path) {
        let _ = run_git(&root, &["worktree", "remove", "--force", worktree_path]);
    }
    let _ = std::fs::remove_dir_all(&wt);
}
