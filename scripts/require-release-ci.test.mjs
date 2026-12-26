// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { requireReleaseCi } from "./require-release-ci.mjs";

const repo = "owner/repo";
const sha = "a".repeat(40);
const run = {
  id: 42,
  head_repository: { full_name: repo },
  head_branch: "1.x",
  head_sha: sha,
  event: "workflow_dispatch",
  path: ".github/workflows/ci.yml",
  status: "completed",
  conclusion: "success",
};
const jobs = [
  "CI Required",
  "Knowledge CI Required",
  "About CI Required",
  "Repository checks",
].map((name) => ({
  name,
  head_sha: sha,
  conclusion: "success",
}));
function check(runs, results = jobs) {
  return requireReleaseCi(repo, sha, (path) => {
    if (
      path ===
      "repos/owner/repo/actions/runs/42/jobs?filter=latest&per_page=100"
    )
      return { jobs: results };
    assert.equal(
      path,
      "repos/owner/repo/actions/workflows/ci.yml/runs?branch=1.x&event=workflow_dispatch&head_sha=" +
        sha +
        "&per_page=1",
    );
    return { workflow_runs: runs };
  });
}
test("only the latest successful manual full suite on the release commit qualifies", () => {
  assert.equal(check([run]), 42);
  assert.throws(() => check([]), /full CI/);
  for (const change of [
    { head_sha: "b".repeat(40) },
    { head_repository: { full_name: "other/repo" } },
    { event: "pull_request" },
    { path: ".github/workflows/mainline.yml" },
    { head_branch: "other" },
    { status: "waiting" },
    { conclusion: "failure" },
    { conclusion: "cancelled" },
  ])
    assert.throws(() => check([{ ...run, ...change }, run]), /full CI/);
  assert.throws(() => check([run], jobs.slice(1)), /CI Required/);
  assert.throws(
    () =>
      check([run], [{ ...jobs[0], conclusion: "skipped" }, ...jobs.slice(1)]),
    /CI Required/,
  );
});
