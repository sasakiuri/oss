// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

test("scope checks catch committed, staged, renamed and untracked paths without modifying claims", (t) => {
  const root = mkdtempSync(join(tmpdir(), "work-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.org", ...args],
      { cwd: root },
    );
  git("init", "-q");
  const site = join(root, "site");
  mkdirSync(site);
  const shared = join(root, "shared.txt");
  writeFileSync(shared, "original");
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/1.x", "HEAD");
  assert.throws(() => workClaim(["--check"], root), /Reserve/);
  const initial = workClaim(["site"], root);
  const check = () => workClaim(["--check"], site);
  writeFileSync(join(site, "local"), "owned");
  assert.deepEqual(check(), initial);
  const untracked = join(root, "site-tools");
  writeFileSync(untracked, "outside");
  assert.throws(check, /site-tools/);
  rmSync(untracked);
  writeFileSync(shared, "changed");
  assert.throws(check, /shared.txt/);
  git("add", "shared.txt");
  writeFileSync(shared, "original");
  assert.throws(check, /shared.txt/);
  git("restore", "--staged", "shared.txt");
  git("mv", "shared.txt", "site/imported.txt");
  assert.throws(check, /shared.txt/);
  git("commit", "-qm", "move");
  assert.throws(check, /shared.txt/);
  assert.deepEqual(workClaim(["--check", "HEAD"], root), initial);
  assert.deepEqual(workClaim(["--list"], root), initial);
});
