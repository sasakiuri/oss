// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";

const root = "repos/sasakiuri/oss/git";

function api(...args) {
  return JSON.parse(execFileSync("gh", ["api", ...args], { encoding: "utf8" }));
}

export function startIntegration(batch, request = api) {
  if (
    typeof batch !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(batch)
  ) {
    throw new Error("Expected area/batch, for example saika/next.");
  }

  // Resolve after approval, even if the workflow was requested hours ago.
  const { object } = request(`${root}/ref/heads/1.x`);
  if (object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(object.sha)) {
    throw new Error("Cannot identify the 1.x commit.");
  }
  const ref = `refs/heads/integration/${batch}`;
  // Create only. Concurrent requests or a reused name must never reset work.
  const created = request(
    "--method",
    "POST",
    `${root}/refs`,
    "-f",
    `ref=${ref}`,
    "-f",
    `sha=${object.sha}`,
  );
  if (created.ref !== ref || created.object?.sha !== object.sha) {
    throw new Error(
      "Unexpected branch creation response. Check GitHub before retrying.",
    );
  }
  return `Created integration/${batch} at ${object.sha}`;
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error("Pass one area/batch name.");
  console.log(startIntegration(process.argv[2]));
}
