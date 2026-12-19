// SPDX-License-Identifier: MIT
import { basename } from "node:path";
import { readFileSync } from "node:fs";

const { applications, binaryExtensions } = JSON.parse(
  readFileSync(new URL("./saika-suite.json", import.meta.url), "utf8"),
);
const channel = process.argv[2];
if (!["release", "canary"].includes(channel))
  throw new Error("Expected release or canary");
const stable = channel === "release";
const binaries = binaryExtensions.map((extension) => "*." + extension);

const apps = applications
  .filter(({ electron }) => electron)
  .map(({ directory, electron, workspace }) => {
    const name = basename(directory).replace(/^saika-/, "");
    const namespace = electron.updateMetadataNamespace;
    const metadata =
      namespace === null
        ? [
            "latest*.yml",
            ...(stable ? ["alpha*.yml", "beta*.yml", "rc*.yml"] : []),
            "*.blockmap",
          ]
        : stable
          ? [namespace + "-*.yml", "*.blockmap"]
          : [];
    const source = (pattern) => `${directory}/release/${pattern}`;
    const artifact = (pattern) => `artifacts/${name}/${pattern}`;
    return {
      name,
      product: electron.product,
      workspace,
      directory,
      metadata,
      source,
      artifact,
    };
  });
const lines = (paths) => paths.join("\n");
// Lane publishes all its files first. The namespaced applications follow in format
// order, then each application's metadata. Checksums use only the binaries.
const [lane, ...others] = apps;
const plan = {
  workspaces: JSON.stringify(apps.map((app) => app.workspace)),
  extensions: binaryExtensions.join(" "),
  applications: lines(
    apps.map(({ name, product, directory }) =>
      [name, product, directory + "/release"].join("|"),
    ),
  ),
  attest: lines(apps.flatMap((app) => binaries.map(app.source))),
  upload: Object.fromEntries(
    apps.map((app) => [
      app.name,
      lines([...binaries, ...app.metadata].map(app.source)),
    ]),
  ),
  publish: lines([
    ...[...binaries, ...lane.metadata].map(lane.artifact),
    ...binaries.flatMap((pattern) =>
      others.map((app) => app.artifact(pattern)),
    ),
    ...others.flatMap((app) => app.metadata.map(app.artifact)),
    ...(stable ? ["artifacts/SHA256SUMS.txt"] : []),
  ]),
};
console.log(JSON.stringify(plan));
