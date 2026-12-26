// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyDeployment } from "./verify-knowledge-deployment.mjs";

test("the bypass secret is only used for the verified production URL on this commit", () => {
  const sha = "a".repeat(40);
  const url = "https://nilay-knowledge-revision-team.vercel.app";
  const creator = { login: "vercel[bot]" };
  const check = (deployment = {}, status = {}, input = url) =>
    verifyDeployment(
      {
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_SHA: sha,
        SMOKE_BASE_URL: input,
      },
      (path) =>
        path.includes("/statuses?")
          ? [
              {
                creator,
                state: "success",
                environment_url: url + "/",
                ...status,
              },
            ]
          : [
              {
                id: 42,
                creator,
                sha,
                environment: "Production",
                ...deployment,
              },
            ],
    );
  check();
  for (const change of [
    { sha: "0".repeat(40) },
    { environment: "Preview" },
    { creator: null },
  ]) {
    assert.throws(() => check(change));
  }
  for (const change of [
    { state: "failure" },
    { creator: null },
    { environment_url: url + "-other" },
  ]) {
    assert.throws(() => check({}, change));
  }
  assert.throws(() => check({}, {}, url + ".example.org"));
});
