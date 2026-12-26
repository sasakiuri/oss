// SPDX-License-Identifier: MIT
// Use a trusted 1.x checkout. Never check out or execute a proposed update.
import { execFileSync } from "node:child_process";

const repo = "sasakiuri/oss";
const batch = "integration/deps/queue";
const branch = "1.x";
const isLocal = (pr) =>
  pr.head.repo?.full_name === repo && pr.base.repo?.full_name === repo;
const eligible = (pr, target) =>
  isLocal(pr) &&
  pr.state === "open" &&
  pr.base.ref === target &&
  pr.user.login === "dependabot[bot]" &&
  pr.user.id === 49699333 &&
  pr.head.ref.startsWith("dependabot/") &&
  !pr.auto_merge &&
  !pr.draft;
const isCandidate = (pr) => eligible(pr, branch);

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

// A recreation discards edits. Only request it for one verified, bot-only
// commit on the dependency batch. Never check out or execute PR contents.
const conflicted = (pr, sha) =>
  eligible(pr, batch) &&
  pr.head.sha === sha &&
  pr.mergeable === false &&
  pr.mergeable_state === "dirty" &&
  pr.commits === 1 &&
  !/Dependabot is (rebasing|recreating)/i.test(pr.body ?? "");

export async function refreshConflicts(tip, get = api) {
  const checkTip = async () => {
    const current = await get("git/ref/heads/1.x");
    if (current.object.sha !== tip || !/^[0-9a-f]{40}$/.test(tip))
      throw new Error("Stale 1.x revision");
  };
  await checkTip();
  const promoting = async () =>
    (await pages(get, "pulls?state=open&base=1.x")).some(
      (pr) => isLocal(pr) && pr.head.ref === batch,
    );
  if (await promoting()) return;
  const candidates = await pages(
    get,
    "pulls?state=open&base=" + encodeURIComponent(batch),
  );
  for (const pr of candidates) {
    if (!eligible(pr, batch) || !Number.isSafeInteger(pr.number)) continue;
    const { sha } = pr.head;
    if (!/^[0-9a-f]{40}$/.test(sha)) continue;
    const path = "pulls/" + pr.number;
    const fresh = await get(path);
    if (!conflicted(fresh, sha)) continue;
    const commits = await get(path + "/commits?per_page=2");
    const [commit] = commits;
    if (
      commits.length !== 1 ||
      commit.sha !== sha ||
      commit.author?.id !== 49699333 ||
      commit.author.login !== "dependabot[bot]" ||
      commit.commit?.verification?.verified !== true
    )
      continue;
    const comments = "issues/" + pr.number + "/comments";
    const history = await pages(get, comments + "?sort=created");
    const timestamp = Date.parse(commit.commit.committer?.date);
    if (
      !Number.isFinite(timestamp) ||
      history.some(
        (c) =>
          /^@dependabot\s+(recreate|rebase|ignore|stop)\b/im.test(
            c.body ?? "",
          ) &&
          Date.parse(c.created_at) >= timestamp &&
          ["sasakiuri", "github-actions[bot]"].includes(c.user?.login),
      )
    )
      continue;
    await checkTip();
    if (await promoting()) return;
    const final = await get(path);
    if (
      !conflicted(final, sha) ||
      final.updated_at !== fresh.updated_at ||
      final.base.sha !== fresh.base.sha ||
      final.head.ref !== fresh.head.ref
    )
      continue;
    await get(comments, "POST", { body: "@dependabot recreate" });
    console.log("Requested recreation of dependency PR #" + pr.number);
  }
}

// The owner can request the same conflict repairs without running Mainline.
// Use gh's credential store. No token is read into this process.
export async function refreshLocal(run = execFileSync) {
  const text = (command, args, input) =>
    run(command, args, {
      encoding: "utf8",
      input,
      maxBuffer: 32 * 1024 * 1024,
    });
  const gh = (path, method = "GET", body) =>
    JSON.parse(
      text(
        "gh",
        [
          "api",
          "--hostname",
          "github.com",
          "--method",
          method,
          path,
          ...(body ? ["--input", "-"] : []),
        ],
        body && JSON.stringify(body),
      ),
    );
  if (gh("user").login !== "sasakiuri")
    throw new Error("Use the repository owner's GitHub CLI account.");
  const tip = text("git", ["rev-parse", "HEAD"]).trim();
  await refreshConflicts(tip, (path, method, body) =>
    gh("repos/" + repo + "/" + path, method, body),
  );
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

if (
  import.meta.main &&
  process.argv[2] === "refresh" &&
  !process.env.GITHUB_ACTIONS
) {
  if (process.argv.length !== 3)
    throw new Error("Expected refresh without arguments");
  await refreshLocal();
} else if (import.meta.main) {
  if (
    process.env.GITHUB_REPOSITORY !== repo ||
    process.env.GITHUB_REF !== "refs/heads/1.x"
  )
    throw new Error("Expected the default branch");
  if (process.argv[2] === "route") {
    await routeUpdates(process.env.GITHUB_SHA);
    await refreshConflicts(process.env.GITHUB_SHA);
  } else if (process.argv[2] === "retire") await retireChecks();
  else throw new Error("Expected route or retire");
}
