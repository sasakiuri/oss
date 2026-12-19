// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import yaml from "js-yaml";

import { packageCommands, readWorkingWorkspaces } from "./run-package-ci.mjs";

const apps = ["lane", "director", "vista"];
const binaries = ["*.exe", "*.zip", "*.AppImage", "*.deb"];
const stable = {
  lane: ["latest*.yml", "alpha*.yml", "beta*.yml", "rc*.yml", "*.blockmap"],
  director: ["director-*.yml", "*.blockmap"],
  vista: ["vista-*.yml", "*.blockmap"],
};
const canary = { lane: ["latest*.yml", "*.blockmap"], director: [], vista: [] };

function jobs(channel) {
  const path = new URL(`../.github/workflows/${channel}.yml`, import.meta.url);
  const jobs = yaml.load(readFileSync(path, "utf8")).jobs;
  const preflight = jobs.preflight;
  assert.equal(
    preflight.outputs.artifacts,
    "${{ steps.inventory.outputs.artifacts }}",
  );
  const step = preflight.steps.find((item) => item.id === "inventory");
  assert.ok(step.run.includes("node scripts/saika-artifacts.mjs " + channel));
  const input = JSON.parse(
    execFileSync(process.execPath, ["scripts/saika-artifacts.mjs", channel], {
      encoding: "utf8",
    }),
  );
  for (const key of ["build", "create-release"]) {
    assert.ok(jobs[key].needs.includes("preflight"));
    for (const { env, with: params } of jobs[key].steps) {
      for (const fields of [env, params]) {
        for (const [field, value] of Object.entries(fields ?? {})) {
          const match =
            /^\$\{\{ fromJSON\(needs\.preflight\.outputs\.artifacts\)\.([\w.]+) \}\}$/.exec(
              value,
            );
          if (match)
            fields[field] = match[1]
              .split(".")
              .reduce((object, name) => object[name], input);
        }
      }
    }
  }
  return jobs;
}
function paths(value) {
  return value.trim().split("\n");
}
for (const [channel, metadata] of Object.entries({ release: stable, canary })) {
  test(`${channel} builds all desktop applications before checking notices`, () => {
    const { steps, strategy } = jobs(channel).build;
    const workspaces = readWorkingWorkspaces();
    const expected = apps.map((name) => "@sasakiuri/saika-" + name);
    const tasks = steps.filter((step) => step.env?.CI_PACKAGES_JSON);
    assert.deepEqual(
      tasks.map((step) => step.run),
      [
        "npm run ci:packages -- build:${{ matrix.platform }}",
        "npm run ci:packages -- license-artifacts:check",
      ],
    );
    assert.equal(tasks[0].env.GH_TOKEN, "${{ secrets.GITHUB_TOKEN }}");
    assert.equal(tasks[1].env.GH_TOKEN, undefined);
    for (const { platform } of strategy.matrix.include) {
      const actual = tasks.flatMap((step) =>
        packageCommands(
          step.run.split(" -- ")[1].replace("${{ matrix.platform }}", platform),
          JSON.parse(step.env.CI_PACKAGES_JSON),
          workspaces,
        ),
      );
      assert.deepEqual(
        actual,
        [`build:${platform}`, "license-artifacts:check"].flatMap((task) =>
          expected.map((name) => ["run", task, "--workspace=" + name]),
        ),
      );
    }
    if (channel === "release") {
      const launch = steps.find(
        (step) => step.name === "Smoke test AppImage launches",
      );
      assert.deepEqual(paths(launch.env.APPLICATIONS), [
        "lane|Saika Lane|packages/saika-lane/release",
        "director|Saika Director|packages/saika-director/release",
        "vista|Saika Vista|packages/saika-vista/release",
      ]);
      assert.ok(
        launch.run.includes('smoke_test_appimage "$product" "$directory"'),
      );
      assert.ok(launch.run.includes('done <<< "$APPLICATIONS"'));
    }
  });
  test(`${channel} includes the expected installers and update files in order`, () => {
    const workflow = jobs(channel);
    const build = workflow.build.steps;
    const uploads = build.filter(({ uses }) =>
      uses?.startsWith("actions/upload-artifact@"),
    );
    assert.equal(uploads.length, apps.length);
    const source = (name, pattern) =>
      `packages/saika-${name}/release/${pattern}`;
    apps.forEach((name, index) => {
      assert.equal(
        uploads[index].with.name,
        channel + "-" + name + "-${{ matrix.os }}",
      );
      assert.deepEqual(
        paths(uploads[index].with.path),
        [...binaries, ...metadata[name]].map((pattern) =>
          source(name, pattern),
        ),
      );
    });
    const attest = build.find(
      (step) => step.name === "Attest build provenance",
    );
    if (channel === "release") {
      assert.deepEqual(
        paths(attest.with["subject-path"]),
        apps.flatMap((name) =>
          binaries.map((pattern) => source(name, pattern)),
        ),
      );
    } else assert.equal(attest, undefined);
    const publish = workflow["create-release"].steps.find(
      (step) => step.name === "Create GitHub Release",
    );
    assert.deepEqual(paths(publish.with.files), [
      ...[...binaries, ...metadata.lane].map(
        (pattern) => "artifacts/lane/" + pattern,
      ),
      ...binaries.flatMap((pattern) => [
        "artifacts/director/" + pattern,
        "artifacts/vista/" + pattern,
      ]),
      ...metadata.director.map((pattern) => "artifacts/director/" + pattern),
      ...metadata.vista.map((pattern) => "artifacts/vista/" + pattern),
      ...(channel === "release" ? ["artifacts/SHA256SUMS.txt"] : []),
    ]);
  });
}

test("checksums use basenames and application then format order, skipping absent formats", (t) => {
  const root = mkdtempSync(join(tmpdir(), "saika-checksums-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const step = jobs("release")["create-release"].steps.find(
    (step) => step.name === "Generate checksums",
  );
  const run = () =>
    spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, ...step.env },
    });
  const expected = [];
  for (const [name, files] of Object.entries({
    lane: ["same.exe", "one.zip", "a.deb"],
    director: ["same.exe", "two.AppImage"],
    vista: ["a file.zip"],
  })) {
    const directory = join(root, "artifacts", name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "latest.yml"), "metadata");
    writeFileSync(join(directory, "extra.blockmap"), "blockmap");
    for (const file of files) {
      const bytes = name + file;
      writeFileSync(join(directory, file), bytes);
      expected.push(
        createHash("sha256").update(bytes).digest("hex") + "  " + file,
      );
    }
  }
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    readFileSync(join(root, "artifacts/SHA256SUMS.txt"), "utf8"),
    expected.join("\n") + "\n",
  );
  rmSync(join(root, "artifacts/vista/a file.zip"));
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /No Saika Vista release artifacts found/);
});
