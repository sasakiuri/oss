// SPDX-License-Identifier: MIT
// Only run on the trusted default branch after approval. Never execute a PR.
const repo = "sasakiuri/oss";
const batch = "integration/deps/queue";
const branch = "1.x";
const isLocal = (pr) =>
  pr.head.repo?.full_name === repo && pr.base.repo?.full_name === repo;
const isCandidate = (pr) =>
  isLocal(pr) &&
  pr.state === "open" &&
  pr.base.ref === branch &&
  pr.user.login === "dependabot[bot]" &&
  pr.user.id === 49699333 &&
  pr.head.ref.startsWith("dependabot/") &&
  !pr.auto_merge &&
  !pr.draft;

async function api(path, method = "GET", body) {
  const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${process.env.GH_TOKEN}`,
      "content-type": "application/json",
    },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`GitHub ${method} failed with ${res.status}`);
  if (res.status !== 202) return res.json();
}

async function pages(get, path, key) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const result = await get(`${path}&per_page=100&page=${page}`);
    const rows = key ? result[key] : result;
    if (!Array.isArray(rows)) throw new Error("Missing GitHub list");
    all.push(...rows);
    if (rows.length < 100) return all;
  }
  throw new Error("Too many items to inspect safely");
}

export async function routeUpdates(tip, get = api) {
  const current = await get("git/ref/heads/1.x");
  if (current.object.sha !== tip || !/^[0-9a-f]{40}$/.test(tip))
    throw new Error("Stale 1.x revision");
  const pulls = await pages(get, "pulls?state=open&base=1.x");
  if (pulls.some((pr) => isLocal(pr) && pr.head.ref === batch)) return;
  const refs = await get(`git/matching-refs/heads/${batch}`);
  if (!refs.some((r) => r.ref === `refs/heads/${batch}`)) {
    // Creation only. Never reset existing work to a different commit.
    await get("git/refs", "POST", { ref: `refs/heads/${batch}`, sha: tip });
  }
  for (const pr of pulls.filter(isCandidate)) {
    const fresh = await get(`pulls/${pr.number}`);
    if (!isCandidate(fresh) || fresh.head.sha !== pr.head.sha) continue;
    await get(`pulls/${pr.number}`, "PATCH", { base: batch });
    console.log(`Moved dependency PR #${pr.number} to ${batch}`);
  }
}

const waiting = (run) =>
  run.path === ".github/workflows/ci.yml" &&
  run.event === "pull_request" &&
  run.status === "waiting" &&
  run.head_repository?.full_name === repo &&
  Boolean(run.head_branch);

export async function retireChecks(get = api) {
  const runs = await pages(
    get,
    "actions/workflows/ci.yml/runs?event=pull_request&status=waiting",
    "workflow_runs",
  );
  for (const run of runs.filter(waiting)) {
    // GitHub may drop pull_requests from runs after the branch is removed.
    const head = encodeURIComponent("sasakiuri:" + run.head_branch);
    const pulls = await pages(get, `pulls?state=all&head=${head}`);
    const matching = pulls.filter(
      (pr) => isLocal(pr) && pr.head.ref === run.head_branch,
    );
    const linked = matching.filter(
      (pr) =>
        run.pull_requests.some((p) => p.number === pr.number) ||
        pr.head.sha === run.head_sha,
    );
    if (
      !linked.length ||
      matching.some(
        (pr) =>
          pr.state === "open" &&
          pr.base.ref === branch &&
          pr.head.sha === run.head_sha,
      )
    )
      continue;
    const obsolete = linked.every(
      (pr) =>
        pr.state === "closed" ||
        pr.base.ref !== branch ||
        (pr.head.sha !== run.head_sha &&
          Date.parse(pr.updated_at) > Date.parse(run.created_at)),
    );
    if (!obsolete) continue;
    const path = `actions/runs/${run.id}`;
    const fresh = await get(path);
    if (
      !waiting(fresh) ||
      fresh.head_sha !== run.head_sha ||
      fresh.run_attempt !== run.run_attempt
    )
      continue;
    await get(`${path}/cancel`, "POST");
    console.log(`Cancelled obsolete waiting CI run ${run.id}`);
  }
}

if (import.meta.main) {
  if (
    process.env.GITHUB_REPOSITORY !== repo ||
    process.env.GITHUB_REF !== "refs/heads/1.x"
  )
    throw new Error("Expected the default branch");
  if (process.argv[2] === "route") await routeUpdates(process.env.GITHUB_SHA);
  else if (process.argv[2] === "retire") await retireChecks();
  else throw new Error("Expected route or retire");
}
