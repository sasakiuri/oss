// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";

import { Linter } from "eslint";
import tseslint from "typescript-eslint";

import {
  preloadRestrictedImports,
  rendererRestrictedImports,
  restrictImports,
} from "../electron.js";

function restricted(specifiers, patterns, own) {
  const source = specifiers
    .map((specifier, index) => `import * as m${index} from '${specifier}';`)
    .join("\n");
  const messages = new Linter().verify(
    source,
    [
      {
        files: ["**/*.ts"],
        languageOptions: { parser: tseslint.parser },
        rules: { "no-restricted-imports": restrictImports(patterns, own) },
      },
    ],
    { filename: "src/example.ts" },
  );
  return messages.map(({ line }) => specifiers[line - 1]);
}

const mainProcessOnly = [
  "node:fs",
  "fs",
  "path",
  "@sasakiuri/saika-ipc/main",
  "@sasakiuri/saika-updater/main",
  "@sasakiuri/saika-protocol/vista-node",
  "@sasakiuri/saika-protocol/v3-node/tls-identity",
  "@sasakiuri/saika-platform/window",
];
const portable = [
  "@/renderer/presentation/constants/shortcuts",
  "./events/handlers",
  "@sasakiuri/saika-ipc",
  "@sasakiuri/saika-ipc/preload",
  "@sasakiuri/saika-protocol/Vista",
  "@sasakiuri/saika-protocol/v3/json",
  "@sasakiuri/saika-updater",
  "zod",
  "react",
];

test("renderers cannot import Node.js, Electron or main-process modules", () => {
  assert.deepEqual(
    restricted(
      [...mainProcessOnly, "electron", ...portable],
      rendererRestrictedImports,
    ),
    [...mainProcessOnly, "electron"],
  );
});

test("preload scripts can import Electron but not Node.js or main-process modules", () => {
  assert.deepEqual(
    restricted(
      [...mainProcessOnly, "electron", ...portable],
      preloadRestrictedImports,
    ),
    mainProcessOnly,
  );
});

test("an application adds its own restrictions to the same setting", () => {
  assert.deepEqual(
    restricted(
      ["@/main/service", "electron", "zod", "lodash"],
      rendererRestrictedImports,
      {
        paths: [{ name: "lodash", message: "Use the platform." }],
        patterns: [{ group: ["@/main/*"], message: "Use IPC." }],
      },
    ),
    ["@/main/service", "electron", "lodash"],
  );
});
