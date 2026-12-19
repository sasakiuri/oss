// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { Linter } from "eslint";

import suite from "./saika-suite.json" with { type: "json" };

for (const { directory, electron } of suite.applications) {
  if (!electron) continue;
  test(`${directory} keeps the shared IPC contract portable`, async () => {
    const { default: config } = await import(
      `../${directory}/eslint.config.mjs`
    );
    const banned = [
      "node:fs",
      "fs",
      "electron",
      "@sasakiuri/saika-ipc/main",
      "@sasakiuri/saika-updater/main",
      "@sasakiuri/saika-protocol/vista-node",
      "@sasakiuri/saika-platform/window",
    ];
    const allowed = [
      "@sasakiuri/saika-ipc",
      "@sasakiuri/saika-updater/ipc",
      "@sasakiuri/saika-protocol/Vista",
      "zod",
    ];
    const modules = [...banned, ...allowed];
    const source = modules.map((name) => `import '${name}';`).join("\n");
    const messages = new Linter().verify(source, config, {
      filename: "src/shared/ipc.ts",
    });
    assert.deepEqual(
      messages
        .filter(({ ruleId }) => ruleId === "no-restricted-imports")
        .map(({ line }) => modules[line - 1]),
      banned,
    );
  });
}
