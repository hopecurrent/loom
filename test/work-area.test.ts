// SPDX-License-Identifier: LicenseRef-Proprietary
// The work area for the checks: the container script and the clone script. The
// container runtime is a stand-in that records what it was asked, so these tests
// run anywhere, and never start the bar inside the bar.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const container = join(root, "scripts/checks-container.sh");
const workArea = join(root, "scripts/work-area.sh");
const dockerfile = join(root, "scripts/checks.Dockerfile");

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

function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {
    ...process.env,
    SPEC: undefined,
    SANITIZE_TERMS: undefined,
    ...extra,
  };
  for (const name of REPO_ENV) delete out[name];
  return out;
}

function git(dir: string, ...args: string[]): string {
  const ran = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", ...args],
    { cwd: dir, encoding: "utf8", env: env() },
  );
  assert.equal(ran.status, 0, `git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

function put(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

/** A stand-in for `docker` that records its calls and the tars copied in. */
const FAKE_DOCKER = `#!/bin/sh
log="$FAKE_DOCKER_LOG"
echo "$*" >>"$log/calls"
case "$1" in
  info) exit 0 ;;
  image) exit 0 ;;
  build) exit 0 ;;
  create) echo fake-container ;;
  cp)
    n=$(ls "$log" | grep -c '^cp-')
    cat >"$log/cp-$n.tar"
    echo "$3" >"$log/cp-$n.dest"
    ;;
  start) exit "\${FAKE_DOCKER_STATUS:-0}" ;;
  rm) exit 0 ;;
esac
`;

interface Rig {
  dir: string;
  bin: string;
  log: string;
  spec: string;
  env: (extra?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

function withRig(fn: (rig: Rig) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "loom-work-area-test-"));
  try {
    const bin = join(dir, "bin");
    const log = join(dir, "log");
    mkdirSync(bin);
    mkdirSync(log);
    writeFileSync(join(bin, "docker"), FAKE_DOCKER);
    chmodSync(join(bin, "docker"), 0o755);
    const spec = join(dir, "spec");
    mkdirSync(spec);
    git(spec, "init", "--quiet", "-b", "main");
    put(spec, "README.md", "spec\n");
    git(spec, "add", "-A");
    git(spec, "commit", "--quiet", "-m", "spec");
    const rigEnv = (extra: NodeJS.ProcessEnv = {}) =>
      env({
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        FAKE_DOCKER_LOG: log,
        TMPDIR: dir,
        ...extra,
      });
    fn({ dir, bin, log, spec, env: rigEnv });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A tree with a history: one tracked file, then a deletion, an ignored file, an untracked one. */
function makeTree(dir: string): string {
  const tree = join(dir, "tree");
  mkdirSync(tree);
  git(tree, "init", "--quiet", "-b", "main");
  put(tree, ".gitignore", "node_modules/\n/spec\n");
  put(tree, "kept.txt", "kept\n");
  put(tree, "gone.txt", "gone\n");
  git(tree, "add", "-A");
  git(tree, "commit", "--quiet", "-m", "tree");
  rmSync(join(tree, "gone.txt"));
  put(tree, "untracked.txt", "new\n");
  put(tree, "node_modules/pkg/index.js", "ignored\n");
  return tree;
}

function tarList(file: string): string[] {
  const ran = spawnSync("tar", ["-tf", file], { encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  return ran.stdout.split("\n").filter((l) => l !== "");
}

function copies(log: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(log).filter((n) => n.endsWith(".dest"))) {
    const dest = readFileSync(join(log, name), "utf8").trim();
    out[dest] = join(log, name.replace(/\.dest$/, ".tar"));
  }
  return out;
}

function desk(): string {
  return spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8", env: env() })
    .stdout;
}

test("the image is pinned by digest", () => {
  const text = readFileSync(dockerfile, "utf8");
  assert.match(text, /^FROM node:24[\w.-]*@sha256:[0-9a-f]{64}$/m);
});

test("no script creates a symlink", () => {
  for (const file of [container, workArea, dockerfile]) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /\bln\s+(-\w*s|--symbolic)/, file);
    assert.doesNotMatch(text, /symlink/i, file);
  }
});

test("a missing runtime is a named error", (t) => {
  if (existsSync("/usr/bin/docker") || existsSync("/bin/docker")) {
    t.skip("docker is on the system path");
    return;
  }
  withRig((rig) => {
    const tree = makeTree(rig.dir);
    const ran = spawnSync("/bin/bash", [container, tree, rig.spec], {
      encoding: "utf8",
      env: rig.env({ PATH: "/usr/bin:/bin" }),
    });
    assert.equal(ran.status, 2, ran.stderr);
    assert.match(ran.stderr, /no container runtime: docker is not installed/);
  });
});

test("a runtime that is not running is a named error", () => {
  withRig((rig) => {
    writeFileSync(join(rig.bin, "docker"), "#!/bin/sh\nexit 1\n");
    const tree = makeTree(rig.dir);
    const ran = spawnSync(container, [tree, rig.spec], { encoding: "utf8", env: rig.env() });
    assert.equal(ran.status, 2, ran.stderr);
    assert.match(ran.stderr, /container runtime is not running/);
  });
});

test("a spec that is not a checkout is refused before anything runs", () => {
  withRig((rig) => {
    const tree = makeTree(rig.dir);
    const ran = spawnSync(container, [tree, join(rig.dir, "nowhere")], {
      encoding: "utf8",
      env: rig.env(),
    });
    assert.equal(ran.status, 2, ran.stderr);
    assert.match(ran.stderr, /no spec checkout at/);
    assert.equal(existsSync(join(rig.log, "calls")), false);
  });
});

test("the tree and the spec are copied in, and nothing is mounted", () => {
  withRig((rig) => {
    const tree = makeTree(rig.dir);
    const before = git(tree, "status", "--porcelain");
    const ran = spawnSync(container, [tree, rig.spec], {
      encoding: "utf8",
      env: rig.env({ SANITIZE_TERMS: "a-term" }),
    });
    assert.equal(ran.status, 0, ran.stderr);

    const calls = readFileSync(join(rig.log, "calls"), "utf8");
    assert.doesNotMatch(calls, /(^|\s)(-v|--volume|--mount)(\s|=)/m);
    assert.match(calls, /create .*--env SPEC=\/spec/);
    assert.match(calls, /create .*--env SANITIZE_TERMS(\s|$)/);
    assert.doesNotMatch(calls, /a-term/, "the terms travel by name, not in a command line");
    assert.match(calls, /start --attach fake-container/);

    const sent = copies(rig.log);
    assert.deepEqual(Object.keys(sent).sort(), ["fake-container:/spec", "fake-container:/work"]);
    const work = tarList(sent["fake-container:/work"]).map((n) => n.replace(/^\.\//, ""));
    assert.ok(work.includes("kept.txt"));
    assert.ok(work.includes("untracked.txt"));
    assert.ok(work.some((n) => n === ".git" || n.startsWith(".git/")), "the history goes in");
    assert.ok(!work.includes("gone.txt"), "a deleted file is not sent");
    assert.ok(!work.some((n) => n.startsWith("node_modules")), "an ignored file is not sent");
    const spec = tarList(sent["fake-container:/spec"]).map((n) => n.replace(/^\.\//, ""));
    assert.ok(spec.includes("README.md"));
    assert.ok(spec.some((n) => n.startsWith(".git/")), "the spec goes in with its .git");

    assert.equal(git(tree, "status", "--porcelain"), before, "the tree is read, not written");
  });
});

test("the container's status is the script's status", () => {
  withRig((rig) => {
    const tree = makeTree(rig.dir);
    const red = spawnSync(container, [tree, rig.spec], {
      encoding: "utf8",
      env: rig.env({ FAKE_DOCKER_STATUS: "3" }),
    });
    assert.equal(red.status, 3);
  });
});

test("the spec defaults to SPEC", () => {
  withRig((rig) => {
    const tree = makeTree(rig.dir);
    const ran = spawnSync(container, [tree], {
      encoding: "utf8",
      env: rig.env({ SPEC: rig.spec }),
    });
    assert.equal(ran.status, 0, ran.stderr);
  });
});

test("the work area clones outside the desk, runs, and removes the clone after a pass", () => {
  withRig((rig) => {
    const before = desk();
    const ran = spawnSync(workArea, ["HEAD"], {
      encoding: "utf8",
      env: rig.env({ SPEC: rig.spec }),
    });
    assert.equal(ran.status, 0, ran.stderr);
    const lines = ran.stdout.split("\n").filter((l) => l !== "");
    assert.equal(lines.length, 1, "one path on stdout");
    const path = lines[0];
    assert.ok(!path.startsWith(root + sep), "outside the repository");
    assert.equal(existsSync(path), false, "removed after a pass");
    assert.equal(desk(), before, "the desk is untouched");

    const sent = copies(rig.log);
    assert.ok(sent["fake-container:/work"] !== undefined);
    const work = tarList(sent["fake-container:/work"]);
    assert.ok(work.some((n) => n.replace(/^\.\//, "") === "package.json"));
    assert.ok(!work.some((n) => /(^|\/)spec\//.test(n)), "the spec is sent apart, not in /work");
  });
});

test("--keep keeps the clone, and a failure keeps it too", () => {
  withRig((rig) => {
    const kept = spawnSync(workArea, ["--keep", "HEAD"], {
      encoding: "utf8",
      env: rig.env({ SPEC: rig.spec }),
    });
    assert.equal(kept.status, 0, kept.stderr);
    const path = kept.stdout.trim();
    assert.ok(existsSync(join(path, "spec", ".git")), "the spec is cloned into spec/");
    assert.ok(existsSync(join(path, "checks")));

    const red = spawnSync(workArea, ["HEAD"], {
      encoding: "utf8",
      env: rig.env({ SPEC: rig.spec, FAKE_DOCKER_STATUS: "1" }),
    });
    assert.equal(red.status, 1);
    assert.ok(existsSync(red.stdout.trim()), "a failed clone is kept");
    assert.match(red.stderr, /the clone is kept at/);
  });
});

test("an unknown ref is refused", () => {
  withRig((rig) => {
    const ran = spawnSync(workArea, ["no-such-ref"], {
      encoding: "utf8",
      env: rig.env({ SPEC: rig.spec }),
    });
    assert.equal(ran.status, 2, ran.stderr);
    assert.match(ran.stderr, /no commit named no-such-ref/);
  });
});
