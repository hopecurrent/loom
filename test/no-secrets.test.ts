// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const script = join(root, "scripts/no-secrets.sh");

const REPO_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_PREFIX",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_QUARANTINE_PATH",
];

function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  // The terms in the caller's environment are not these tests' terms.
  const env: NodeJS.ProcessEnv = { ...process.env, SANITIZE_TERMS: undefined, ...extra };
  for (const name of REPO_ENV) delete env[name];
  return env;
}

function git(dir: string, args: readonly string[]): void {
  const ran = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: cleanEnv() });
  assert.equal(ran.status, 0, ran.stderr);
}

function withRepo(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-secrets-"));
  try {
    git(dir, ["init", "-q"]);
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function add(dir: string, file: string, text: string): void {
  writeFileSync(join(dir, file), text);
  git(dir, ["add", "-f", file]);
}

function run(dir: string, env: NodeJS.ProcessEnv = {}, terms?: string) {
  return spawnSync("bash", terms === undefined ? [script, dir] : [script, dir, terms], {
    encoding: "utf8",
    env: cleanEnv(env),
  });
}

test("a clean tree passes", () => {
  withRepo((dir) => {
    add(dir, "README.md", "# a clean tree\n");
    const ran = run(dir);
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, /no-secrets: clean/);
  });
});

test("a provider token fails, and the line is named without the token", () => {
  withRepo((dir) => {
    const token = `sk-${"a".repeat(24)}`;
    add(dir, "notes.md", `token: ${token}\n`);
    const ran = run(dir);
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /notes\.md:1:/);
    assert.match(ran.stderr, /a key or token/);
    assert.equal(ran.stderr.includes(token), false, "the secret is not printed");
  });
});

test("a filled-in credential assignment fails", () => {
  withRepo((dir) => {
    const name = "API_TOKEN=";
    add(dir, "config.txt", `${name}${"abcdefgh"}\n`);
    const ran = run(dir);
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /a credential is assigned/);
  });
});

test("a tracked .env file fails", () => {
  withRepo((dir) => {
    add(dir, ".env", "PLAIN=value\n");
    const ran = run(dir);
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /\.env: a key or \.env file is tracked/);
  });
});

test("a term from .sanitize fails, and only while the term is there", () => {
  withRepo((dir) => {
    const term = `${"D"}awn${" "}Sherman`;
    add(dir, "notes.md", `${term}\n`);
    writeFileSync(join(dir, ".sanitize"), `${term}\n`);
    assert.equal(run(dir).status, 1);
    rmSync(join(dir, ".sanitize"));
    assert.equal(run(dir).status, 0);
  });
});

test("a term from SANITIZE_TERMS fails", () => {
  withRepo((dir) => {
    const term = `${"com"}mondeal`;
    add(dir, "notes.md", `${term}\n`);
    const ran = run(dir, { SANITIZE_TERMS: `${term}, another` });
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /a term that must not be published/);
  });
});

test("an explicit terms file covers a tree with no .sanitize", () => {
  withRepo((dir) => {
    const term = `${"D"}awn${" "}Sherman`;
    add(dir, "notes.md", `${term}\n`);
    const terms = join(dir, "terms.txt");
    writeFileSync(terms, `${term}\n`);
    assert.equal(run(dir).status, 0, "no .sanitize in the tree");
    const ran = run(dir, {}, terms);
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /a term that must not be published/);
  });
});
