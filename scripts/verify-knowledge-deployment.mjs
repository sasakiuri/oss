// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function api(path) {
  return JSON.parse(
    execFileSync("gh", ["api", path], {
      encoding: "utf8",
      timeout: 20_000,
      maxBuffer: 8 * 1024 * 1024,
    }),
  );
}

export function verifyDeployment(
  { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, SMOKE_BASE_URL: url },
  read = api,
) {
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") ||
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    !/^https:\/\/nilay-knowledge-[a-z0-9-]+\.vercel\.app\/?$/.test(url ?? "")
  ) {
    throw new Error("Expected a Knowledge deployment URL and GitHub commit.");
  }
  const endpoint = "repos/" + repo + "/deployments";
  const deployments = read(endpoint + "?sha=" + sha + "&per_page=100");
  const isVercel = (item) => item?.creator?.login === "vercel[bot]";
  for (const deployment of deployments) {
    if (
      !isVercel(deployment) ||
      deployment.sha !== sha ||
      !Number.isSafeInteger(deployment.id) ||
      !(
        deployment.production_environment ||
        /^production(?:$|\s)/i.test(deployment.environment ?? "")
      )
    )
      continue;
    const [status] = read(
      endpoint + "/" + deployment.id + "/statuses?per_page=1",
    );
    if (
      isVercel(status) &&
      status.state === "success" &&
      status.environment_url?.replace(/\/$/, "") === url.replace(/\/$/, "")
    )
      return;
  }
  throw new Error(
    "No successful Vercel production deployment matches this URL and 1.x commit.",
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  verifyDeployment(process.env);
