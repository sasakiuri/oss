// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { verifiedPromotion } from "./verified-promotion.mjs";
const repo = { full_name: "sasakiuri/oss" };
const commit = "a".repeat(40),
  head = "b".repeat(40),
  tree = { sha: "c".repeat(40) };
function fixture() {
  const pr = {
    state: "closed",
    merged_at: "2026-12-26T09:04:59Z",
    merge_commit_sha: commit,
    base: { ref: "1.x", repo },
    head: { sha: head, ref: "integration/repo/next", repo },
  };
  const run = {
    id: 123,
    head_sha: head,
    head_branch: pr.head.ref,
    head_repository: repo,
    event: "pull_request",
    path: ".github/workflows/ci.yml",
    status: "completed",
    conclusion: "success",
    updated_at: "2026-12-26T09:03:30Z",
  };
  const jobs = [
    "approval",
    "CI Required",
    "validate",
    "dependency-review",
    "gitleaks",
    "Analyze (javascript-typescript)",
    "About CI Required",
    "Knowledge CI Required",
    "knowledge / Lighthouse",
    "about / Build",
    "about / Quality checks",
    "knowledge / Build",
    "knowledge / Quality checks",
    "about / E2E (1/4)",
    "about / E2E (2/4)",
    "about / E2E (3/4)",
    "about / E2E (4/4)",
    "knowledge / E2E (1/2)",
    "knowledge / E2E (2/2)",
  ].map((name) => ({
    name,
    conclusion: "success",
    head_sha: head,
    run_id: 123,
  }));
  const obj = {
    pr,
    run,
    jobs,
    published: { sha: commit, tree },
    candidate: { sha: head, tree },
    pulls: [pr],
    runs: [run],
  };
  obj.check = () =>
    verifiedPromotion(commit, async (path) => {
      if (path.startsWith("commits/")) return obj.pulls;
      if (path === "git/commits/" + head) return obj.candidate;
      if (path === "git/commits/" + commit) return obj.published;
      if (path.startsWith("actions/runs?")) return { workflow_runs: obj.runs };
      if (path.startsWith("actions/runs/123/jobs"))
        return { jobs: obj.jobs, total_count: obj.jobs.length };
      assert.fail(path);
    });
  return obj;
}
test("a rebased integration with exactly the tested content reuses both site suites", async () => {
  assert.equal(await fixture().check(), 123);
});
test("mismatches, incomplete results and newer failed attempts require full site testing", async () => {
  for (const mutate of [
    (x) => x.pulls.push(x.pr),
    (x) => (x.pr.state = "open"),
    (x) => (x.pr.head.repo = null),
    (x) => (x.pr.base.ref = "other"),
    (x) => (x.pr.merge_commit_sha = head),
    (x) => (x.candidate.tree = { sha: "d".repeat(40) }),
    (x) => (x.run.head_sha = commit),
    (x) => (x.run.event = "workflow_dispatch"),
    (x) => (x.run.path = "another.yml"),
    (x) => (x.run.conclusion = "failure"),
    (x) => (x.run.updated_at = "2026-12-27T00:00:00Z"),
    (x) => (x.run.head_repository = null),
    (x) => x.runs.push({ ...x.run, id: 124, conclusion: "failure" }),
    (x) => x.jobs.pop(),
    (x) => x.jobs.push(x.jobs[1]),
    (x) => (x.jobs[0].run_id = 124),
    (x) => (x.jobs[1].head_sha = commit),
    (x) => (x.pr.head.ref = x.run.head_branch = "fix/other"),
  ]) {
    const x = fixture();
    mutate(x);
    assert.equal(await x.check(), undefined);
  }
  for (const { name } of fixture().jobs) {
    const x = fixture();
    x.jobs.find((j) => j.name === name).conclusion = "skipped";
    assert.equal(await x.check(), undefined, name);
  }
});
