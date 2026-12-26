// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function api(path) {
  return JSON.parse(
    execFileSync("gh", ["api", path], {
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    }),
  );
}

export function requireReleaseCi(repo, sha, read = api) {
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") ||
    !/^[a-f0-9]{40}$/.test(sha ?? "")
  ) {
    throw new Error("Expected a repository and commit SHA.");
  }
  const root = "repos/" + repo + "/actions";
  const [run] = read(
    root +
      "/workflows/ci.yml/runs?branch=1.x&event=workflow_dispatch&head_sha=" +
      sha +
      "&per_page=1",
  ).workflow_runs;
  if (
    !run ||
    !Number.isSafeInteger(run.id) ||
    run.head_repository?.full_name !== repo ||
    run.head_branch !== "1.x" ||
    run.head_sha !== sha ||
    run.event !== "workflow_dispatch" ||
    run.path !== ".github/workflows/ci.yml" ||
    run.status !== "completed" ||
    run.conclusion !== "success"
  ) {
    throw new Error(
      "Run and approve full CI on 1.x for " + sha + " before releasing.",
    );
  }
  const { jobs } = read(
    root + "/runs/" + run.id + "/jobs?filter=latest&per_page=100",
  );
  for (const name of [
    "CI Required",
    "Knowledge CI Required",
    "About CI Required",
    "Repository checks",
  ]) {
    if (
      !jobs.some(
        (job) =>
          job.name === name &&
          job.conclusion === "success" &&
          job.head_sha === sha,
      )
    ) {
      throw new Error("Missing successful full CI job: " + name);
    }
  }
  return run.id;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(
    "Verified release CI run",
    requireReleaseCi(process.env.GITHUB_REPOSITORY, process.env.GITHUB_SHA),
  );
}
