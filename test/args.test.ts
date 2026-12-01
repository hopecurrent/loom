// SPDX-License-Identifier: LicenseRef-Proprietary
import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/args.ts";

test("splits the command from its flags", () => {
  const { command, flags } = parseArgs(["enqueue", "--repo", "--issue=7"]);
  assert.equal(command, "enqueue");
  assert.equal(flags.repo, true);
  assert.equal(flags.issue, "7");
});

test("an empty command line asks for help", () => {
  assert.deepEqual(parseArgs([]), { command: "help", flags: {} });
});

test("bare arguments are not flags", () => {
  assert.deepEqual(parseArgs(["land", "job/1"]), {
    command: "land",
    flags: {},
  });
});
