// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  affectedByLockfile,
  readGitWorkspaces,
  selectCiPackages,
} from "./select-ci-packages.mjs";
import {
  packageCommands,
  readWorkingWorkspaces,
  runCommands,
} from "./run-package-ci.mjs";

export function changedTests(ref = "origin/1.x", cwd = process.cwd()) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
  const target = git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    ref + "^{commit}",
  ).trim();
  const base = git("merge-base", target, "HEAD").trim();
  const files = [
    ...git("diff", "--name-only", "--no-renames", "-z", base, "--").split("\0"),
    ...git("ls-files", "--others", "--exclude-standard", "-z").split("\0"),
  ].filter(Boolean);
  const previous = readGitWorkspaces(base, cwd);
  const current = readWorkingWorkspaces(cwd);
  let lockfile;
  if (files.includes("package-lock.json")) {
    try {
      lockfile = affectedByLockfile(
        JSON.parse(git("show", base + ":package-lock.json")),
        JSON.parse(readFileSync(resolve(cwd, "package-lock.json"), "utf8")),
        [...previous, ...current],
      );
    } catch {
      // The shared selector falls back to every workspace without lock evidence.
    }
  }
  const plan = selectCiPackages(files, current, previous, lockfile);
  const commands = packageCommands("test", plan.selectedWorkspaces, current, {
    includeDocs: true,
    coverage: false,
  });
  if (
    files.some((file) =>
      /^(scripts\/|\.github\/|packages\/(?:repo-tooling|eslint-config)\/|package\.json$)/.test(
        file,
      ),
    )
  ) {
    commands.unshift(["run", "test:tooling"]);
  }
  if (plan.text) commands.push(["run", "lint:text"]);
  return { commands, reasons: plan.reasons };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { base: { type: "string" }, "dry-run": { type: "boolean" } },
  });
  const { commands, reasons } = changedTests(values.base);
  for (const reason of new Set(reasons)) console.log(reason);
  for (const args of commands) console.log("npm", ...args);
  if (!commands.length) console.log("No applicable local test scripts.");
  else if (!values["dry-run"])
    process.exitCode = runCommands(commands, process.env.npm_execpath);
}
