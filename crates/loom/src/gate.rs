// SPDX-License-Identifier: LicenseRef-Proprietary
//! The gate: merge one candidate onto the current `main`, run the repository's
//! own bar in the merged tree, and land only the tree that passed.
//!
//! Two things here are load-bearing and easy to get wrong:
//!
//! * The bar is read from `main`, never from the merged tree, so a candidate
//!   cannot widen its own acceptance by editing `.loom/bar`.
//! * Landing re-does the merge and requires the resulting tree to equal the
//!   tree the checks saw. If `main` moved underneath a green candidate, the
//!   landing refuses and the candidate goes back to the suite.

use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{bail, Context, Result};
use loom_core::{next_step, Candidate, CandidateState, Check, Job, State, Step};
use loom_store::Store;

/// The file in the target repository that names its checks, one shell command
/// per line, `#` for a comment.
pub const BAR: &str = ".loom/bar";

/// `steps` bounds one invocation. A candidate needs two steps — test, then
/// land — so this is a budget, not a candidate count.
pub fn run(db: &str, repo: &str, work: &str, steps: u32) -> Result<()> {
    let mut store = Store::open(db)?;
    let repo = PathBuf::from(repo);
    let work = PathBuf::from(work);
    std::fs::create_dir_all(&work).context("creating the work area")?;

    for _ in 0..steps {
        promote(&mut store, &repo)?;
        if !one(&mut store, &repo, &work)? {
            break;
        }
    }
    Ok(())
}

/// Offer every succeeded job whose branch exists. Promotion is idempotent on
/// the head commit, so running it every pass costs nothing.
fn promote(store: &mut Store, repo: &Path) -> Result<()> {
    let now = now_ms();
    for job in store.jobs()? {
        if job.state != State::Succeeded {
            continue;
        }
        promote_one(store, repo, &job, now)?;
    }
    Ok(())
}

fn promote_one(store: &mut Store, repo: &Path, job: &Job, now: i64) -> Result<bool> {
    let branch = format!("job/{}", job.id);
    let spec = format!("refs/heads/{branch}");
    let Some(head) = rev(repo, &spec) else {
        return Ok(false);
    };
    let candidate = Candidate {
        id: head.clone(),
        job: job.id.clone(),
        branch,
        base: job.base.clone(),
        head,
        state: CandidateState::Queued,
        tested_on: None,
        tested_tree: None,
        landed_commit: None,
        reason: None,
        created_at: now,
        updated_at: now,
    };
    let fresh = store.enqueue_candidate(&candidate, now)?;
    if fresh {
        println!("candidate {} for {}", short(&candidate.id), candidate.branch);
    }
    Ok(fresh)
}

fn one(store: &mut Store, repo: &Path, work: &Path) -> Result<bool> {
    let Some(candidate) = store.next_candidate()? else {
        return Ok(false);
    };
    let main = rev(repo, "refs/heads/main").context("the repository has no main branch")?;

    let step = next_step(&candidate, &main);
    eprintln!(
        "gate: {} {} (main {})",
        short(&candidate.id),
        match step {
            Step::Test => "test",
            Step::Land => "land",
            Step::Wait => "wait",
        },
        short(&main)
    );

    match step {
        Step::Wait => Ok(false),
        Step::Test => {
            test(store, repo, work, &candidate, &main)?;
            Ok(true)
        }
        Step::Land => {
            land(store, repo, work, &candidate, &main)?;
            Ok(true)
        }
    }
}

fn test(
    store: &mut Store,
    repo: &Path,
    work: &Path,
    candidate: &Candidate,
    main: &str,
) -> Result<()> {
    store.mark_testing(&candidate.id, now_ms())?;

    let wt = work.join(format!("gate-{}", short(&candidate.id)));
    let _ = remove_worktree(repo, &wt);
    git(repo, &["worktree", "add", "--detach", path(&wt), main])?;

    // The bar comes from main, not from the candidate's merged tree.
    let bar = git(&wt, &["show", &format!("{main}:{BAR}")]).ok();

    let merged = git(&wt, &["merge", "--no-ff", "--no-edit", "-q", &candidate.head]);
    let tree = rev(&wt, "HEAD^{tree}");

    let mut checks = Vec::new();
    let mut passed = true;

    match (&merged, &bar) {
        (Err(error), _) => {
            passed = false;
            checks.push(Check {
                name: "merge".into(),
                passed: false,
                detail: tail(&error.to_string()),
            });
        }
        (Ok(_), None) => {
            passed = false;
            checks.push(Check {
                name: "bar".into(),
                passed: false,
                detail: format!("no {BAR} on main: the gate will not invent one"),
            });
        }
        (Ok(_), Some(bar)) => {
            for line in bar.lines() {
                let command = line.trim();
                if command.is_empty() || command.starts_with('#') {
                    continue;
                }
                let output = Command::new("sh")
                    .arg("-c")
                    .arg(command)
                    .current_dir(&wt)
                    .output()
                    .with_context(|| format!("running {command}"))?;
                let ok = output.status.success();
                passed &= ok;
                checks.push(Check {
                    name: command.to_string(),
                    passed: ok,
                    detail: tail(&format!(
                        "{}{}",
                        String::from_utf8_lossy(&output.stdout),
                        String::from_utf8_lossy(&output.stderr)
                    )),
                });
            }
        }
    }

    let reason = if passed {
        None
    } else {
        Some(
            checks
                .iter()
                .find(|check| !check.passed)
                .map(|check| check.name.clone())
                .unwrap_or_else(|| "unknown".into()),
        )
    };

    store.record_test(
        &candidate.id,
        main,
        tree.as_deref(),
        &checks,
        passed,
        reason.as_deref(),
        now_ms(),
    )?;

    for check in &checks {
        println!(
            "  {} {} {}",
            if check.passed { "ok  " } else { "fail" },
            check.name,
            if check.passed { "" } else { &check.detail }
        );
    }

    let _ = remove_worktree(repo, &wt);
    Ok(())
}

fn land(
    store: &mut Store,
    repo: &Path,
    work: &Path,
    candidate: &Candidate,
    main: &str,
) -> Result<()> {
    let wt = work.join(format!("gate-{}", short(&candidate.id)));
    let _ = remove_worktree(repo, &wt);
    git(repo, &["worktree", "add", "--detach", path(&wt), main])?;
    git(&wt, &["merge", "--no-ff", "--no-edit", "-q", &candidate.head])?;

    let tree = rev(&wt, "HEAD^{tree}");
    let merged = rev(&wt, "HEAD");

    // The tree that lands must be the tree the checks saw. If it is not, main
    // moved or the merge is not reproducible, and the candidate goes back to
    // the suite rather than landing on evidence that no longer applies.
    if tree.as_deref() != candidate.tested_tree.as_deref() {
        eprintln!("gate: {} changed since it was tested; retesting", short(&candidate.id));
        store.mark_testing(&candidate.id, now_ms())?;
        let _ = remove_worktree(repo, &wt);
        return Ok(());
    }

    let merged = merged.context("no merge commit")?;

    if git(repo, &["remote"]).map(|out| out.contains("origin")).unwrap_or(false) {
        git(&wt, &["push", "origin", &format!("{merged}:refs/heads/main")])
            .context("pushing main")?;
    }
    git(repo, &["update-ref", "refs/heads/main", &merged])?;

    store.land_candidate(&candidate.id, &merged, now_ms())?;
    println!("landed {} as {}", short(&candidate.id), short(&merged));

    let _ = remove_worktree(repo, &wt);
    Ok(())
}

// --- git --------------------------------------------------------------------

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .with_context(|| format!("git {}", args.join(" ")))?;
    if !output.status.success() {
        bail!(
            "git {} failed: {}",
            args.join(" "),
            tail(&String::from_utf8_lossy(&output.stderr))
        );
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// A revision, or nothing. Used for "does this branch exist", where absence is
/// an ordinary answer rather than an error.
fn rev(dir: &Path, spec: &str) -> Option<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["rev-parse", "--verify", "--quiet", spec])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn remove_worktree(repo: &Path, wt: &Path) -> Result<()> {
    let _ = git(repo, &["worktree", "remove", "--force", path(wt)]);
    let _ = git(repo, &["worktree", "prune"]);
    Ok(())
}

fn path(p: &Path) -> &str {
    p.to_str().expect("paths are utf-8")
}

fn short(sha: &str) -> &str {
    &sha[..sha.len().min(12)]
}

fn tail(text: &str) -> String {
    let text = text.trim();
    if text.len() <= 300 {
        return text.to_string();
    }
    let mut start = text.len() - 300;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    text[start..].to_string()
}

fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock before the epoch")
        .as_millis() as i64
}
