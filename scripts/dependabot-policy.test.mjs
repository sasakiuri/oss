// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import yaml from "js-yaml";
import { routeUpdates, retireChecks } from "./maintain-integration.mjs";

const config = (file) =>
  yaml.load(
    readFileSync(new URL("../.github/" + file, import.meta.url), "utf8"),
  );
const batch = "integration/deps/queue";
const repo = { full_name: "sasakiuri/oss" };
const tip = "a".repeat(40);
const pull = {
  number: 12,
  user: { login: "dependabot[bot]", id: 49699333 },
  state: "open",
  base: { ref: "1.x", repo },
  head: { ref: "dependabot/npm_and_yarn/pkg", sha: "b".repeat(40), repo },
};
const run = {
  id: 99,
  head_repository: repo,
  head_branch: pull.head.ref,
  head_sha: pull.head.sha,
  run_attempt: 1,
  path: ".github/workflows/ci.yml",
  event: "pull_request",
  status: "waiting",
  pull_requests: [{ number: 12 }],
  created_at: "2026-01-01T00:00:00Z",
};

test("one root lockfile, all ecosystems use the dependency batch, no direct auto-merge", () => {
  const { updates } = config("dependabot.yml");
  assert.equal(updates.length, 5);
  for (const item of updates) {
    assert.equal(item["target-branch"], batch);
    assert.equal(item.cooldown["default-days"], 7);
  }
  const npm = updates.filter((u) => u["package-ecosystem"] === "npm");
  assert.equal(npm.length, 1);
  assert.equal(npm[0].directory, "/");
  for (const group of ["npm-development", "npm-production"]) {
    assert.deepEqual(npm[0].groups[group]["update-types"].sort(), [
      "minor",
      "patch",
    ]);
  }
  const actions = updates.find(
    (u) => u["package-ecosystem"] === "github-actions",
  );
  assert.deepEqual(
    actions.groups["actions-compatible"]["update-types"].sort(),
    ["minor", "patch"],
  );
  const ci = config("workflows/ci.yml");
  assert.equal(ci.jobs.dependabot, undefined);
  assert.doesNotMatch(JSON.stringify(ci), /gh pr (merge|review)/);
  const main = config("workflows/mainline.yml");
  assert.deepEqual(main.jobs.dependencies.permissions, {
    contents: "write",
    "pull-requests": "write",
  });
  assert.deepEqual(main.jobs.retire.permissions, {
    actions: "write",
    contents: "read",
    "pull-requests": "read",
  });
});

async function route(pulls, { exists = true, fresh = pull, head = tip } = {}) {
  const calls = [];
  await routeUpdates(tip, async (path, method, body) => {
    if (method) {
      calls.push([path, method, body]);
      return;
    }
    if (path === "git/ref/heads/1.x") return { object: { sha: head } };
    if (path.startsWith("pulls?")) return pulls;
    if (path.startsWith("git/matching-refs/"))
      return exists ? [{ ref: "refs/heads/" + batch }] : [];
    if (path === "pulls/12") return fresh;
    assert.fail(path);
  });
  return calls;
}
test("create a missing branch, route only eligible updates and never reset the ref", async () => {
  const move = ["pulls/12", "PATCH", { base: batch }];
  assert.deepEqual(await route([pull], { exists: false }), [
    ["git/refs", "POST", { ref: "refs/heads/" + batch, sha: tip }],
    move,
  ]);
  assert.deepEqual(await route([pull]), [move]);
  await assert.rejects(route([pull], { head: "c".repeat(40) }), /Stale/);
  assert.deepEqual(
    await route([pull, { ...pull, head: { ...pull.head, ref: batch } }]),
    [],
  );
  for (const change of [
    { state: "closed" },
    { draft: true },
    { user: { login: "dependabot[bot]", id: 1 } },
    { head: { ...pull.head, repo: { full_name: "fork/oss" } } },
    { head: { ...pull.head, ref: "feature/work" } },
    { auto_merge: {} },
    { base: { ref: "elsewhere", repo } },
  ]) {
    assert.deepEqual(await route([{ ...pull, ...change }]), []);
    assert.deepEqual(
      await route([pull], { fresh: { ...pull, ...change } }),
      [],
    );
  }
  assert.deepEqual(
    await route([pull], {
      fresh: { ...pull, head: { ...pull.head, sha: "changed" } },
    }),
    [],
  );
});

async function sweep(prs, item = run, fresh = item) {
  const calls = [];
  await retireChecks(async (path, method) => {
    if (method) {
      calls.push([path, method]);
      return;
    }
    if (path.startsWith("actions/workflows/ci.yml/runs?"))
      return { workflow_runs: [item] };
    if (path.startsWith("pulls?")) return prs;
    if (path === "actions/runs/99") return fresh;
    assert.fail(path);
  });
  return calls;
}
test("cancel only stale, closed or rerouted waits, including detached PR links", async () => {
  const cancel = [["actions/runs/99/cancel", "POST"]];
  const closed = { ...pull, state: "closed" };
  assert.deepEqual(await sweep([closed]), cancel);
  assert.deepEqual(
    await sweep([closed], { ...run, pull_requests: [] }),
    cancel,
  );
  assert.deepEqual(
    await sweep([{ ...pull, base: { ref: batch, repo } }]),
    cancel,
  );
  assert.deepEqual(
    await sweep([
      {
        ...pull,
        updated_at: "2026-01-02T00:00:00Z",
        head: { ...pull.head, sha: "new" },
      },
    ]),
    cancel,
  );
  for (const rows of [
    [],
    [pull],
    [closed, pull],
    [{ ...closed, head: { ...closed.head, repo: null } }],
  ]) {
    assert.deepEqual(await sweep(rows), []);
  }
  for (const change of [
    { status: "in_progress" },
    { event: "workflow_dispatch" },
    { path: ".github/workflows/version.yml" },
    { head_repository: null },
  ]) {
    assert.deepEqual(await sweep([closed], { ...run, ...change }), []);
    assert.deepEqual(await sweep([closed], run, { ...run, ...change }), []);
  }
  assert.deepEqual(await sweep([closed], run, { ...run, run_attempt: 2 }), []);
});
