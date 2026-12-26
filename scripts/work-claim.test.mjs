// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { workClaim } from "./work-claim.mjs";

test("local scopes are atomic, reject overlapping paths and expire with worktrees", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "work-claim-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const other = join(dir, "second");
  const root = join(dir, "main");
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", root);
  git(
    "-C",
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--allow-empty",
    "-qm",
    "fixture",
  );
  git("-C", root, "worktree", "add", "--detach", "-q", other, "HEAD");
  workClaim(["packages/site/", "package-lock.json"], root);
  workClaim(["packages/site-tools"], other);
  for (const path of [
    "packages",
    "packages/site/a.ts",
    "packages\\site",
    "PACKAGE-LOCK.JSON",
  ]) {
    assert.throws(() => workClaim([path], other), /overlaps/);
  }
  for (const path of [
    ".",
    "../elsewhere",
    "/outside",
    ".git/config",
    "C:\\temp",
    "**",
  ]) {
    assert.throws(() => workClaim([path], root), /relative/);
  }
  assert.deepEqual(
    workClaim(["--list"], root).map((c) => c.paths),
    [["packages/site", "package-lock.json"], ["packages/site-tools"]],
  );
  workClaim(["--release"], root);
  workClaim(["packages/site"], other);
  git("-C", root, "worktree", "remove", other);
  assert.deepEqual(workClaim([], root), []);
  assert.equal(git("-C", root, "status", "--porcelain"), "");
});
