// SPDX-License-Identifier: MIT
// One editable scope per local Git worktree. Never writes to the checkout.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

function normalize(input) {
  const path = posix.normalize(input.replaceAll("\\", "/")).replace(/\/$/, "");
  if (
    !path ||
    /^(?:\.\.?$|\.\.\/|\.git(?:\/|$)|\/|[a-z]:|-)/i.test(path) ||
    /[\0\r\n*?]/.test(path)
  )
    throw new Error("Use repository-relative paths: " + input);
  return path;
}

function overlaps(left, right) {
  const a = left.toLowerCase() + "/";
  const b = right.toLowerCase() + "/";
  return a.startsWith(b) || b.startsWith(a);
}

export function workClaim(args, cwd = process.cwd()) {
  const git = (...params) =>
    execFileSync("git", params, { cwd, encoding: "utf8" }).trimEnd();
  const root = git("rev-parse", "--show-toplevel");
  const file = join(
    git("rev-parse", "--path-format=absolute", "--git-common-dir"),
    "oss-work-claims.json",
  );
  const lock = file + ".lock";
  const list = args.length === 0 || (args.length === 1 && args[0] === "--list");
  const release = args.length === 1 && args[0] === "--release";
  const paths = list || release ? [] : [...new Set(args.map(normalize))];
  if (!list) writeFileSync(lock, "", { flag: "wx" });
  try {
    const active = new Set(
      git("worktree", "list", "--porcelain", "-z")
        .split("\0")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice(9)),
    );
    if (!active.has(root))
      throw new Error("Cannot identify the active Git worktree.");
    const claims = (
      existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []
    ).filter(
      (claim) => active.has(claim.root) && (list || claim.root !== root),
    );
    if (list) return claims;
    for (const claim of claims) {
      for (const path of paths) {
        if (claim.paths.some((other) => overlaps(path, other)))
          throw new Error(path + " overlaps the scope in " + claim.root);
      }
    }
    if (!release) claims.push({ root, paths });
    writeFileSync(lock, JSON.stringify(claims) + "\n");
    renameSync(lock, file);
    return claims;
  } catch (error) {
    if (!list && existsSync(lock)) unlinkSync(lock);
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const claims = workClaim(process.argv.slice(2));
    if (!claims.length) console.log("No active worktree claims.");
    for (const { root, paths } of claims) console.log(root, paths.join(", "));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
