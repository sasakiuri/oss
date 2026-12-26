// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import yaml from "js-yaml";
import {
  routeUpdates,
  retireChecks,
  refreshConflicts,
  refreshLocal,
} from "./maintain-integration.mjs";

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
    assert.deepEqual(item.schedule, {
      interval: "monthly",
      time: "02:00",
      timezone: "Asia/Tokyo",
    });
    assert.equal(item["rebase-strategy"], "auto");
    assert.equal(item.cooldown["default-days"], 7);
  }
  const npm = updates.filter((u) => u["package-ecosystem"] === "npm");
  assert.equal(npm.length, 1);
  assert.equal(npm[0].directory, "/");
  const groups = Object.keys(npm[0].groups);
  assert.ok(groups.indexOf("vitest-suite") < groups.indexOf("npm-development"));
  assert.deepEqual(npm[0].groups["vitest-suite"], {
    "applies-to": "version-updates",
    patterns: ["vitest", "@vitest/*"],
    "update-types": ["minor", "patch"],
  });
  const images = updates.find((u) => u["package-ecosystem"] === "docker");
  assert.deepEqual(images.ignore, [
    {
      "dependency-name": "node",
      "update-types": ["version-update:semver-major"],
    },
  ]);
  for (const group of ["npm-development", "npm-production"]) {
    assert.deepEqual(npm[0].groups[group]["update-types"].sort(), [
      "minor",
      "patch",
    ]);
  }
  assert.deepEqual(npm[0].groups["npm-major"], {
    "applies-to": "version-updates",
    "update-types": ["major"],
  });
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

test("recreate only unresolved conflicts on a verified bot-only batch head", async () => {
  const dirty = {
    ...pull,
    base: { ...pull.base, ref: batch, sha: tip },
    mergeable: false,
    mergeable_state: "dirty",
    commits: 1,
  };
  const commit = {
    sha: pull.head.sha,
    author: pull.user,
    commit: {
      verification: { verified: true },
      committer: { date: "2026-12-24T00:00:00Z" },
    },
  };
  async function attempt({
    candidate = dirty,
    final = candidate,
    commits = [commit],
    comments = [],
    promote = false,
    advance = false,
    local = false,
  } = {}) {
    let calls = 0,
      reads = 0,
      tips = 0;
    const writes = [];
    function request(path, method, body) {
      if (method) return writes.push([path, method, body]);
      if (path === "git/ref/heads/1.x")
        return {
          object: { sha: advance && ++tips > 1 ? "d".repeat(40) : tip },
        };
      if (path.startsWith("pulls?state=open&base=1.x"))
        return promote && ++calls > 1
          ? [{ ...pull, head: { ...pull.head, ref: batch } }]
          : [];
      if (path.startsWith("pulls?state=open&base=integration%2Fdeps%2Fqueue"))
        return [candidate];
      if (path === "pulls/12") return ++reads === 1 ? candidate : final;
      if (path === "pulls/12/commits?per_page=2") return commits;
      if (path.startsWith("issues/12/comments?")) return comments;
      assert.fail(path);
    }
    if (local) {
      await refreshLocal((name, args, options) => {
        if (name === "git") {
          assert.deepEqual(args, ["rev-parse", "HEAD"]);
          return tip + "\n";
        }
        assert.equal(name, "gh");
        assert.deepEqual(args.slice(0, 4), [
          "api",
          "--hostname",
          "github.com",
          "--method",
        ]);
        const [, , , , method, endpoint, ...flags] = args;
        if (endpoint === "user") return JSON.stringify({ login: "sasakiuri" });
        const prefix = "repos/sasakiuri/oss/";
        assert.ok(endpoint.startsWith(prefix));
        const path = endpoint.slice(prefix.length);
        if (method === "GET") return JSON.stringify(request(path));
        assert.deepEqual(flags, ["--input", "-"]);
        return JSON.stringify(request(path, method, JSON.parse(options.input)));
      });
    } else await refreshConflicts(tip, request);
    return writes;
  }
  assert.deepEqual(await attempt(), [
    ["issues/12/comments", "POST", { body: "@dependabot recreate" }],
  ]);
  assert.deepEqual(await attempt({ local: true }), await attempt());
  await assert.rejects(attempt({ advance: true }), /Stale/);
  await assert.rejects(
    refreshLocal(() => '{"login":"someone-else"}'),
    /owner/,
  );
  for (const patch of [
    { user: { ...pull.user, id: 1 } },
    { commits: 2 },
    { draft: true },
    { base: pull.base },
    { state: "closed" },
    { mergeable: null },
    { mergeable_state: "unstable" },
    { head: { ...pull.head, repo: { full_name: "other/repo" } } },
    { body: "Dependabot is rebasing this PR" },
  ])
    assert.deepEqual(await attempt({ candidate: { ...dirty, ...patch } }), []);
  for (const options of [
    { promote: true },
    { commits: [] },
    { commits: [commit, commit] },
    { commits: [{ ...commit, author: { login: "owner", id: 1 } }] },
    { commits: [{ ...commit, commit: { verification: { verified: false } } }] },
    { final: { ...dirty, head: { ...dirty.head, sha: tip } } },
    { final: { ...dirty, updated_at: "2026-12-26T00:00:00Z" } },
    { final: { ...dirty, base: { ...dirty.base, sha: "c".repeat(40) } } },
    {
      comments: [
        {
          body: "@dependabot recreate",
          user: { login: "sasakiuri" },
          created_at: "2026-12-25T00:00:00Z",
        },
      ],
    },
  ])
    assert.deepEqual(await attempt(options), []);
});
