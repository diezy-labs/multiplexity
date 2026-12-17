//! Per-turn scratch directory for the agent process.
//!
//! macOS `git` is an `xcrun` shim that keeps a tool-lookup cache. Inside the read-only Codex
//! sandbox it cannot create that cache and prints `couldn't create cache file`. The cache is
//! pre-warmed here, outside the sandbox, in a private directory that the sandbox may only read.
use super::process;
use crate::AppState;
use std::{
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

const STALE_AFTER: Duration = Duration::from_secs(24 * 3600);

pub struct Scratch {
    dir: PathBuf,
}

impl Scratch {
    /// Create `<data>/agent-tmp/<id>` (owner-only) and warm the git lookup cache there.
    pub async fn create(state: &AppState) -> Option<Self> {
        if !cfg!(target_os = "macos") {
            return None;
        }
        let parent = state.data_dir.join("agent-tmp");
        remove_stale(&parent);
        let dir = parent.join(uuid::Uuid::new_v4().to_string());
        let mut builder = tokio::fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        builder.mode(0o700);
        if builder.create(&dir).await.is_err() {
            tracing::warn!("cannot create the agent scratch directory");
            return None;
        }
        let scratch = Self { dir };
        process::warm_xcrun_cache(&scratch.cache_file()).await;
        Some(scratch)
    }

    pub fn path(&self) -> &Path {
        &self.dir
    }

    /// Value of the `xcrun_db` variable that points xcrun at the warmed cache.
    pub fn cache_file(&self) -> PathBuf {
        self.dir.join("xcrun_db")
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Remove directories that a crashed run left behind (shortcut: age based, not owner-pid based).
fn remove_stale(parent: &Path) {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|t| SystemTime::now().duration_since(t).unwrap_or_default() > STALE_AFTER);
        if old {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn scratch_is_private_warmed_and_removed_on_drop() {
        let data = tempfile::tempdir().expect("tmp");
        let state = AppState::new(data.path().to_path_buf()).expect("state");
        let scratch = Scratch::create(&state).await.expect("scratch");
        let dir = scratch.path().to_path_buf();
        assert!(dir.starts_with(data.path().join("agent-tmp")));
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&dir).expect("meta").permissions().mode();
            assert_eq!(mode & 0o077, 0, "owner only");
        }
        assert!(scratch.cache_file().is_file(), "git cache is warmed");
        drop(scratch);
        assert!(!dir.exists(), "removed with the turn");
    }

    #[tokio::test]
    async fn shims_are_silent_when_the_warmed_directory_cannot_be_written() {
        use std::os::unix::fs::PermissionsExt;
        let data = tempfile::tempdir().expect("tmp");
        let state = AppState::new(data.path().to_path_buf()).expect("state");
        let scratch = Scratch::create(&state).await.expect("scratch");
        let run = |tool: &'static str, cache: PathBuf| async move {
            let mut command = tokio::process::Command::new(tool);
            process::environment(&mut command);
            let output = command
                .env("xcrun_db", cache)
                .arg("--version")
                .output()
                .await
                .expect("tool");
            assert!(output.status.success());
            String::from_utf8_lossy(&output.stderr).into_owned()
        };
        // Same effect as the read-only sandbox: the directory accepts reads and refuses writes.
        let set =
            |mode| std::fs::set_permissions(scratch.path(), std::fs::Permissions::from_mode(mode));
        set(0o500).expect("chmod");
        for tool in ["git", "python3", "clang", "make"] {
            let warmed = run(tool, scratch.cache_file()).await;
            let cold = run(tool, scratch.path().join("never-warmed")).await;
            assert_eq!(warmed, "", "{tool}: warmed cache needs no write");
            assert!(
                cold.contains("couldn't create cache file"),
                "{tool} control: {cold}"
            );
        }
        set(0o700).expect("restore");
    }

    #[test]
    fn stale_directories_are_removed_and_fresh_ones_kept() {
        let data = tempfile::tempdir().expect("tmp");
        let (old, fresh) = (data.path().join("old"), data.path().join("fresh"));
        std::fs::create_dir_all(&old).expect("old");
        std::fs::create_dir_all(&fresh).expect("fresh");
        let past = SystemTime::now() - Duration::from_secs(48 * 3600);
        std::fs::File::open(&old)
            .and_then(|f| f.set_modified(past))
            .expect("age");
        remove_stale(data.path());
        assert!(!old.exists() && fresh.exists());
    }
}
