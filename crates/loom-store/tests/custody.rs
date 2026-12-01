// SPDX-License-Identifier: LicenseRef-Proprietary
//! Every test here is about one question: who holds a job, and what may the
//! holder write. The clock is an argument, so expiry needs no sleep.

use loom_core::{Job, Limits, State, DEFAULT_TTL_MS};
use loom_store::Store;

const TTL: i64 = DEFAULT_TTL_MS;

fn at(t: i64) -> Job {
    Job {
        id: format!("j{t}"),
        source: "test".into(),
        repo: "app".into(),
        base: "main".into(),
        task: "task.md".into(),
        agent: "worker".into(),
        priority: 0,
        attempts: 0,
        max_attempts: 2,
        fence: 0,
        state: State::Queued,
        created_at: t,
        updated_at: t,
    }
}

fn store_with(jobs: &[Job]) -> Store {
    let mut store = Store::memory().unwrap();
    for job in jobs {
        store.enqueue(job, job.created_at).unwrap();
    }
    store
}

#[test]
fn enqueueing_the_same_id_twice_does_not_duplicate_work() {
    let mut store = Store::memory().unwrap();
    assert!(store.enqueue(&at(1), 1).unwrap());
    assert!(!store.enqueue(&at(1), 1).unwrap());
    assert_eq!(store.jobs().unwrap().len(), 1);
}

#[test]
fn the_oldest_queued_job_is_claimed_first() {
    let mut store = store_with(&[at(20), at(10)]);
    let claimed = store
        .claim("w1", TTL, &Limits::default(), 100)
        .unwrap()
        .unwrap();
    assert_eq!(claimed.id, "j10");
    assert_eq!(claimed.state, State::Leased);
    assert_eq!(claimed.fence, 1);
}

#[test]
fn a_second_worker_gets_a_different_job() {
    let mut store = store_with(&[at(10), at(20)]);
    let first = store.claim("w1", TTL, &Limits::default(), 100).unwrap().unwrap();
    let second = store.claim("w2", TTL, &Limits::default(), 100).unwrap().unwrap();
    assert_ne!(first.id, second.id);
}

#[test]
fn nothing_is_claimable_when_the_queue_is_empty() {
    let mut store = store_with(&[]);
    assert!(store
        .claim("w1", TTL, &Limits::default(), 100)
        .unwrap()
        .is_none());
}

#[test]
fn a_live_lease_cannot_be_renewed_by_an_old_fence() {
    let mut store = store_with(&[at(10)]);
    let claimed = store.claim("w1", TTL, &Limits::default(), 100).unwrap().unwrap();
    assert!(store.heartbeat(&claimed.id, claimed.fence, TTL, 110).unwrap());
    // attempt 1 hands the fence to itself; a fence of 0 was never granted.
    assert!(!store.heartbeat(&claimed.id, 0, TTL, 110).unwrap());
}

#[test]
fn an_expired_lease_returns_the_job_and_advances_the_fence() {
    let mut store = store_with(&[at(10)]);
    let claimed = store.claim("w1", TTL, &Limits::default(), 100).unwrap().unwrap();
    let reaped = store.reap(100 + TTL).unwrap();
    assert_eq!(reaped, vec![claimed.id.clone()]);

    let job = store.job(&claimed.id).unwrap().unwrap();
    assert_eq!(job.state, State::Queued);
    assert_eq!(job.fence, claimed.fence + 1);
    assert!(store.leases().unwrap().is_empty());
}

#[test]
fn a_worker_that_lost_its_lease_cannot_report_a_result() {
    let mut store = store_with(&[at(10)]);
    let claimed = store.claim("w1", TTL, &Limits::default(), 100).unwrap().unwrap();
    store.reap(100 + TTL).unwrap();

    // The zombie wakes up and reports with the fence it was given.
    assert!(!store
        .finish(&claimed.id, claimed.fence, State::Succeeded, 100 + TTL + 1)
        .unwrap());

    // The new holder can.
    let again = store.claim("w2", TTL, &Limits::default(), 100 + TTL + 1).unwrap().unwrap();
    assert_eq!(again.fence, claimed.fence + 2);
    assert!(store
        .finish(&again.id, again.fence, State::Succeeded, 100 + TTL + 2)
        .unwrap());
}

#[test]
fn a_job_out_of_attempts_is_lost_not_queued_again() {
    let mut store = Store::memory().unwrap();
    let mut job = at(10);
    job.max_attempts = 1;
    store.enqueue(&job, 10).unwrap();

    store.claim("w1", TTL, &Limits::default(), 100).unwrap().unwrap();
    store.reap(100 + TTL).unwrap();

    assert_eq!(store.job("j10").unwrap().unwrap().state, State::Lost);
    assert!(store
        .claim("w2", TTL, &Limits::default(), 100 + TTL)
        .unwrap()
        .is_none());
}

#[test]
fn a_repository_cap_is_respected_across_workers() {
    let mut store = store_with(&[at(10), at(20)]);
    let limits = Limits { max_per_repo: 1 };
    assert!(store.claim("w1", TTL, &limits, 100).unwrap().is_some());
    assert!(store.claim("w2", TTL, &limits, 100).unwrap().is_none());
}

#[test]
fn finishing_a_job_releases_its_slot() {
    let mut store = store_with(&[at(10), at(20)]);
    let limits = Limits { max_per_repo: 1 };
    let first = store.claim("w1", TTL, &limits, 100).unwrap().unwrap();
    assert!(store
        .finish(&first.id, first.fence, State::Succeeded, 101)
        .unwrap());
    assert!(store.claim("w2", TTL, &limits, 102).unwrap().is_some());
}

#[test]
fn cancel_takes_the_job_away_from_its_worker() {
    let mut store = store_with(&[at(10)]);
    let claimed = store.claim("w1", TTL, &Limits::default(), 100).unwrap().unwrap();
    assert!(store.cancel(&claimed.id, 101).unwrap());
    assert!(!store
        .finish(&claimed.id, claimed.fence, State::Succeeded, 102)
        .unwrap());
    assert!(store.leases().unwrap().is_empty());
}

#[test]
fn the_event_log_records_each_change_of_custody() {
    let mut store = store_with(&[at(10)]);
    let claimed = store.claim("w1", TTL, &Limits::default(), 100).unwrap().unwrap();
    store.reap(100 + TTL).unwrap();

    let kinds: Vec<String> = store
        .events(0)
        .unwrap()
        .into_iter()
        .map(|e| e.kind)
        .collect();
    assert_eq!(
        kinds,
        vec!["job.queued", "job.leased", "lease.lost"]
    );
    assert_eq!(store.events(1).unwrap().len(), 2);
    assert_eq!(claimed.fence, 1);
}
