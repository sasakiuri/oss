// SPDX-License-Identifier: MIT
import { appendFileSync } from "node:fs";

const sha = /^[a-f0-9]{40}$/;
const repository = "sasakiuri/oss";

// A rebase changes commit IDs. Reuse web results only for an identical Git tree
// from a merged, same-repository integration PR and its successful full CI.
export async function verifiedPromotion(commit, get) {
  if (!sha.test(commit)) return;
  const pulls = await get(`commits/${commit}/pulls`);
  if (pulls.length !== 1) return;
  const [pr] = pulls;
  if (
    !pr.merged_at ||
    pr.state !== "closed" ||
    pr.merge_commit_sha !== commit ||
    pr.base.ref !== "1.x" ||
    pr.base.repo.full_name !== repository ||
    pr.head.repo?.full_name !== repository ||
    !sha.test(pr.head.sha) ||
    !/^integration\/[^/]+\/.+/.test(pr.head.ref)
  )
    return;
  const [published, candidate, runs] = await Promise.all([
    get(`git/commits/${commit}`),
    get(`git/commits/${pr.head.sha}`),
    get(`actions/runs?head_sha=${pr.head.sha}&event=pull_request&per_page=100`),
  ]);
  if (
    published.sha !== commit ||
    candidate.sha !== pr.head.sha ||
    !sha.test(published.tree.sha) ||
    published.tree.sha !== candidate.tree.sha
  )
    return;
  const run = runs.workflow_runs
    .filter(
      (r) =>
        r.path === ".github/workflows/ci.yml" &&
        r.event === "pull_request" &&
        r.head_sha === pr.head.sha &&
        r.head_branch === pr.head.ref &&
        r.head_repository?.full_name === repository,
    )
    .sort((a, b) => b.id - a.id)[0];
  if (
    !run ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    !(Date.parse(run.updated_at) <= Date.parse(pr.merged_at)) ||
    !Number.isSafeInteger(run.id)
  )
    return;
  const { jobs, total_count: total } = await get(
    `actions/runs/${run.id}/jobs?per_page=100`,
  );
  if (jobs.length !== total) return;
  const required = [
    "approval",
    "CI Required",
    "validate",
    "dependency-review",
    "gitleaks",
    "Analyze (javascript-typescript)",
    "About CI Required",
    "Knowledge CI Required",
  ];
  for (const [site, count] of [
    ["about", 4],
    ["knowledge", 2],
  ]) {
    required.push(`${site} / Build`, `${site} / Quality checks`);
    for (let i = 1; i <= count; i++)
      required.push(`${site} / E2E (${i}/${count})`);
  }
  required.push("knowledge / Lighthouse");
  for (const name of required) {
    const matching = jobs.filter((j) => j.name === name);
    if (
      matching.length !== 1 ||
      matching[0].conclusion !== "success" ||
      matching[0].run_id !== run.id ||
      matching[0].head_sha !== pr.head.sha
    )
      return;
  }
  return run.id;
}

if (import.meta.main) {
  let verified;
  try {
    verified = await verifiedPromotion(process.env.GITHUB_SHA, async (path) => {
      const response = await fetch(
        `https://api.github.com/repos/${repository}/${path}`,
        {
          headers: { authorization: `Bearer ${process.env.GH_TOKEN}` },
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok) throw new Error("GitHub metadata unavailable");
      return response.json();
    });
  } catch {
    console.warn(
      "Cannot verify the tested tree. Running the normal site checks.",
    );
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `verified=${Boolean(verified)}\n`);
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    verified
      ? `Verified identical tree and successful [integration CI](https://github.com/${repository}/actions/runs/${verified}). Reusing both site suites.\n`
      : "No matching full integration CI. Running checks for affected sites.\n",
  );
}
