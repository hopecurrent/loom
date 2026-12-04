-- SPDX-License-Identifier: LicenseRef-Proprietary
--
-- The store's schema. Jobs, the one lease a job may hold, and the event log.
-- One writer owns this file; every change of custody is one transaction.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA user_version = 1;

CREATE TABLE IF NOT EXISTS jobs (
  id           TEXT    PRIMARY KEY,
  source       TEXT    NOT NULL,
  repo         TEXT    NOT NULL,
  base         TEXT    NOT NULL,
  task         TEXT    NOT NULL,
  input_commit TEXT,
        -- the commit the task file is read from; null reads it where it is
  model        TEXT,
        -- the model the job runs on; null runs LOOM_MODEL
  agent        TEXT    NOT NULL,
  priority     INTEGER NOT NULL DEFAULT 0,
  attempts     INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 2 CHECK (max_attempts >= 1),
  fence        INTEGER NOT NULL DEFAULT 0 CHECK (fence >= 0),
  candidate_branch TEXT,
        -- the branch a green result offers the gate; null until it does
  candidate_head   TEXT,
        -- the head that branch held when the run ended
  state        TEXT    NOT NULL DEFAULT 'queued',
        -- queued | leased | running | succeeded | failed | cancelled | lost
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS jobs_by_state
  ON jobs (state, priority DESC, created_at ASC, id ASC);

-- One lease per job: the primary key is the job id, so LEASE-one is a schema
-- fact and not a rule the code has to remember.
CREATE TABLE IF NOT EXISTS leases (
  job_id TEXT    PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
  worker TEXT    NOT NULL,
  fence  INTEGER NOT NULL,
  until  INTEGER NOT NULL,
  repo   TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS leases_by_expiry ON leases (until);

-- Every change of state appends here. A row is never updated or deleted.
CREATE TABLE IF NOT EXISTS events (
  seq    INTEGER PRIMARY KEY AUTOINCREMENT,
  at     INTEGER NOT NULL,
  kind   TEXT    NOT NULL,
  job_id TEXT,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS events_by_job ON events (job_id, seq);
