// SPDX-License-Identifier: MIT
// Used before dependencies are installed and in the isolated pre-release checks.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const { applications } = JSON.parse(
  readFileSync(new URL("./saika-suite.json", import.meta.url), "utf8"),
);
const versions = applications.map(({ directory, electron }) => {
  const path = join(directory, "package.json");
  const version = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8")).version || "(not set)"
    : "(not found)";
  return {
    name: basename(directory),
    product: electron?.product ?? "Saika Docs",
    version,
  };
});

const [mode, tag] = process.argv.slice(2);
const common = versions[0].version;
const consistent = versions.every(
  ({ version }) => !version.startsWith("(") && version === common,
);

if (mode === "--report") {
  console.log(consistent ? "OK" : "FAIL");
  if (!consistent)
    for (const { name, version } of versions)
      console.log(`${name}: ${version}`);
} else if (mode === "--tag") {
  const match = tag.replace(/^v/, "");
  const mismatch = versions.find(
    ({ version }) => version !== match || version.startsWith("("),
  );
  if (mismatch) {
    console.error(
      `::error::Tag ${tag} does not match ${mismatch.product} version ${mismatch.version}`,
    );
    process.exitCode = 1;
  }
} else if (!consistent) {
  // Keep the diagnostic order used by the version and canary workflows.
  const entries = versions.map(
    ({ product, version }) => `${product.replace(/^Saika /, "")} (${version})`,
  );
  const docs = versions.findIndex(({ name }) => name === "saika-docs");
  const vista = versions.findIndex(({ name }) => name === "saika-vista");
  if (docs > vista && vista >= 0)
    entries.splice(vista, 0, ...entries.splice(docs, 1));
  const details = entries.join(", ");
  console.error(
    mode === "--canary"
      ? `Saika suite versions do not match: ${details}`
      : `::error::Saika suite versions must match: ${details}`,
  );
  process.exitCode = 1;
} else {
  console.log(common);
}
