// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changedTests } from "./test-changed.mjs";

test("changed tests include dependents, untracked, staged and committed changes", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "changed-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const write = (path, data = "") => writeFileSync(join(cwd, path), data);
  git("init", "-q");
  write("package.json", JSON.stringify({ workspaces: ["packages/*"] }));
  for (const name of ["shared", "app", "extra", "other", "unused"]) {
    mkdirSync(join(cwd, "packages", name), { recursive: true });
    write(
      "packages/" + name + "/package.json",
      JSON.stringify({
        name,
        scripts: { test: "vitest run" },
        dependencies: name === "app" ? { shared: "*" } : {},
      }),
    );
  }
  const commit = () =>
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-qm",
      "fixture",
    );
  git("add", ".");
  commit();
  const base = git("rev-parse", "HEAD").trim();
  const run = () => changedTests(base, cwd).commands;
  assert.deepEqual(run(), []);
  write("packages/shared/index.ts");
  git("add", ".");
  commit();
  write("packages/extra/index.ts");
  git("add", ".");
  write("packages/other/index.ts");
  assert.deepEqual(
    run(),
    ["app", "extra", "other", "shared"].map((name) => [
      "run",
      "test",
      "--workspace=" + name,
    ]),
  );
  write("package-lock.json", "{}");
  assert.ok(run().some((args) => args.includes("--workspace=unused")));
});
