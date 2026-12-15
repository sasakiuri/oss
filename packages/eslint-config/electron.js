// SPDX-License-Identifier: MIT
import { builtinModules } from "node:module";

const mainProcessOnly =
  "Sandboxed preload scripts and renderers cannot load Node.js builtins or main-process modules.";

/**
 * Modules that need Node.js or the Electron main process: Node.js builtins, the `main` subpath of a package, Node-only
 * `*-node` subpaths and the main-process platform package. Builtins are exact names, since a bare pattern such as
 * `constants` would also match a directory of that name.
 */
export const preloadRestrictedImports = {
  paths: builtinModules.map((name) => ({ name, message: mainProcessOnly })),
  patterns: [
    {
      group: [
        "node:*",
        "@sasakiuri/*/main",
        "@sasakiuri/*/*-node",
        "@sasakiuri/*/*-node/**",
        "@sasakiuri/saika-platform",
        "@sasakiuri/saika-platform/**",
      ],
      message: mainProcessOnly,
    },
  ],
};

/** Renderers also reach Electron only through the preload bridge. */
export const rendererRestrictedImports = {
  paths: [
    ...preloadRestrictedImports.paths,
    {
      name: "electron",
      message: "Renderers reach Electron through the preload bridge.",
    },
  ],
  patterns: preloadRestrictedImports.patterns,
};

/**
 * A `no-restricted-imports` setting with these restrictions and an application's own `paths` and `patterns`. One
 * file has one setting for the rule, so an application adds its restrictions here instead of in another config
 * object.
 */
export function restrictImports(
  restricted,
  { paths = [], patterns = [] } = {},
) {
  return [
    "error",
    {
      paths: [...restricted.paths, ...paths],
      patterns: [...restricted.patterns, ...patterns],
    },
  ];
}
