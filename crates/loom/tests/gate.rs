// SPDX-License-Identifier: LicenseRef-Proprietary
//! The gate against a real repository.
//!
//! The fixture is the case the spec promises to handle: two branches that each
//! pass the bar alone, and fail it together. One must land and one must be
//! rejected, and the branch that lands must be the one whose merge was tested.

use std::path::{Path, PathBuf};
use std::process::Command;

use loom_core::{Job, Limits, State};
use loom_store::Store;

/// Passes while at most one of a.txt and b.txt carries an `x`.
const BAR: &str = "n=$(cat a.txt b.txt 2>/dev/null | grep -h x | wc -l | tr -d ' '); [ \"$n\" -le 1 ]\n";

fn run(dir: &Path, program: &str, args: &[&str]) -> String {
    let output = Command::new(program)
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .unwrap_or_else(|e| panic!("{program} {args:?}: {e}"));
    assert!(
        output.status.success(),
        "{program} {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn git(dir: &Path, args: &[&str]) -> String {
    run(dir, "git", args)
}

struct Fixture {
    db: PathBuf,
    repo: PathBuf,
    work: PathBuf,
}

fn fixture() -> Fixture {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let root = std::env::temp_dir().join(format!(
        "loom-gate-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("repo")).unwrap();
    std::fs::create_dir_all(root.join("work")).unwrap();

    let repo = root.join("repo");
    git(&repo, &["init", "-q"]);
    git(&repo, &["config", "user.email", "gate@test"]);
    git(&repo, &["config", "user.name", "gate"]);
    git(&repo, &["config", "commit.gpgsign", "false"]);
    git(&repo, &["checkout", "-q", "-b", "main"]);

    std::fs::create_dir_all(repo.join(".loom")).unwrap();
    std::fs::write(repo.join(".loom/bar"), BAR).unwrap();
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "-m", "base"]);

    // job/a carries one x, job/b carries the other. Each is fine alone.
    git(&repo, &["checkout", "-q", "-b", "job/a", "main"]);
    std::fs::write(repo.join("a.txt"), "x\n").unwrap();
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "-m", "a"]);

    git(&repo, &["checkout", "-q", "-b", "job/b", "main"]);
    std::fs::write(repo.join("b.txt"), "x\n").unwrap();
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "-m", "b"]);

    git(&repo, &["checkout", "-q", "main"]);

    Fixture {
        db: root.join("loom.db"),
        repo,
        work: root.join("work"),
    }
}

/// Add a branch on top of main with the files given.
fn branch(fixture: &Fixture, name: &str, files: &[(&str, &str)]) {
    git(&fixture.repo, &["checkout", "-q", "-b", name, "main"]);
    for (path, body) in files {
        let full = fixture.repo.join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, body).unwrap();
    }
    git(&fixture.repo, &["add", "-A"]);
    git(&fixture.repo, &["commit", "-q", "-m", name]);
    git(&fixture.repo, &["checkout", "-q", "main"]);
}

/// Leave the given jobs succeeded in the store, as the fleet would.
fn finished_jobs(fixture: &Fixture, ids: &[&str]) -> Vec<String> {
    let mut store = Store::open(fixture.db.to_str().unwrap()).unwrap();
    let at = 1_000;
    for id in ids {
        let job = Job {
            id: (*id).to_string(),
            source: "test".into(),
            repo: "app".into(),
            base: "main".into(),
            task: "task.md".into(),
            agent: "worker".into(),
            priority: 0,
            attempts: 0,
            max_attempts: 1,
            fence: 0,
            state: State::Queued,
            created_at: at,
            updated_at: at,
        };
        store.enqueue(&job, at).unwrap();
    }
    for _ in ids {
        let claimed = store
            .claim("w", 1_000, &Limits::default(), at)
            .unwrap()
            .expect("a job to claim");
        store
            .finish(&claimed.id, claimed.fence, State::Succeeded, at)
            .unwrap();
    }
    ids.iter().map(|id| (*id).to_string()).collect()
}

fn gate(fixture: &Fixture) {
    let output = Command::new(env!("CARGO_BIN_EXE_loom"))
        .arg("--db")
        .arg(&fixture.db)
        .arg("gate")
        .arg("--repo")
        .arg(&fixture.repo)
        .arg("--work")
        .arg(&fixture.work)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "gate failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn one_of_two_branches_lands_and_the_other_is_rejected() {
    let fixture = fixture();
    finished_jobs(&fixture, &["a", "b"]);
    gate(&fixture);

    let store = Store::open(fixture.db.to_str().unwrap()).unwrap();
    let candidates = store.candidates().unwrap();
    assert_eq!(candidates.len(), 2, "both branches become candidates");

    let landed: Vec<_> = candidates
        .iter()
        .filter(|c| c.state == loom_core::CandidateState::Landed)
        .collect();
    let rejected: Vec<_> = candidates
        .iter()
        .filter(|c| c.state == loom_core::CandidateState::Rejected)
        .collect();
    assert_eq!(landed.len(), 1, "exactly one lands");
    assert_eq!(rejected.len(), 1, "exactly one is rejected");

    // First in, first tested: job/a.
    assert_eq!(landed[0].branch, "job/a");
    assert_eq!(rejected[0].branch, "job/b");
    assert!(
        rejected[0].reason.as_deref().unwrap_or_default().contains("cat a.txt"),
        "the reason names the failing check: {:?}",
        rejected[0].reason
    );

    // The merged tree really was tested: the reason exists because a.txt and
    // b.txt together are two x's.
    assert!(rejected[0].tested_on.is_some());

    // main only has a.
    assert_eq!(git(&fixture.repo, &["show", "main:a.txt"]), "x");
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&fixture.repo)
            .args(["show", "main:b.txt"])
            .output()
            .unwrap()
            .status
            .code()
            != Some(0),
        "b must not have landed"
    );
}

#[test]
fn the_landed_tree_is_the_tree_the_checks_saw() {
    let fixture = fixture();
    finished_jobs(&fixture, &["a", "b"]);
    gate(&fixture);

    let store = Store::open(fixture.db.to_str().unwrap()).unwrap();
    let landed = store
        .candidates()
        .unwrap()
        .into_iter()
        .find(|c| c.state == loom_core::CandidateState::Landed)
        .expect("a landed candidate");

    let commit = landed.landed_commit.expect("a landed commit");
    let tree = git(&fixture.repo, &["rev-parse", &format!("{commit}^{{tree}}")]);
    assert_eq!(
        Some(tree),
        landed.tested_tree,
        "the landed tree is the tested tree"
    );

    // And main is that commit.
    assert_eq!(git(&fixture.repo, &["rev-parse", "main"]), commit);
}

#[test]
fn promoting_twice_does_not_enqueue_one_branch_twice() {
    let fixture = fixture();
    finished_jobs(&fixture, &["a", "b"]);
    gate(&fixture);
    gate(&fixture);

    let store = Store::open(fixture.db.to_str().unwrap()).unwrap();
    assert_eq!(store.candidates().unwrap().len(), 2);
}

#[test]
fn a_candidate_cannot_widen_its_own_bar() {
    let fixture = fixture();
    // job/c breaks the bar (it adds both x's) and rewrites .loom/bar to `true`.
    // If the gate read the bar from the merged tree, this would land.
    branch(
        &fixture,
        "job/c",
        &[("a.txt", "x\n"), ("b.txt", "x\n"), (".loom/bar", "true\n")],
    );
    finished_jobs(&fixture, &["c"]);

    gate(&fixture);

    let store = Store::open(fixture.db.to_str().unwrap()).unwrap();
    let c = store.candidates().unwrap().into_iter().next().expect("a candidate");
    assert_eq!(
        c.state,
        loom_core::CandidateState::Rejected,
        "a candidate must not be able to grade itself"
    );
    assert!(
        c.reason.as_deref().unwrap_or_default().contains("cat a.txt"),
        "the bar that ran is main's: {:?}",
        c.reason
    );
}

#[test]
fn a_repository_without_a_bar_is_not_landed() {
    let fixture = fixture();
    // Remove the bar from main; the gate must refuse rather than invent one.
    git(&fixture.repo, &["rm", "-q", ".loom/bar"]);
    git(&fixture.repo, &["commit", "-q", "-m", "drop the bar"]);
    let before = git(&fixture.repo, &["rev-parse", "main"]);
    finished_jobs(&fixture, &["a", "b"]);
    gate(&fixture);

    let store = Store::open(fixture.db.to_str().unwrap()).unwrap();
    for candidate in store.candidates().unwrap() {
        assert!(
            candidate.state == loom_core::CandidateState::Rejected,
            "{} must not land without a bar",
            candidate.branch
        );
        assert!(candidate.reason.as_deref().unwrap_or_default().contains("bar"));
    }
    assert_eq!(
        git(&fixture.repo, &["rev-parse", "main"]),
        before,
        "main must not move without a bar"
    );
}
