// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const suite = ["saika-lane", "saika-director", "saika-vista", "saika-docs"];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "saika-release-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(file, content) {
    const target = join(root, file);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  }
  function pkg(name, options = {}) {
    const dir = `packages/${name}`;
    const license =
      options.license ?? (suite.includes(name) ? "Apache-2.0" : "MIT");
    write(
      `${dir}/package.json`,
      JSON.stringify({
        name: `@sasakiuri/${name}`,
        version: "0.4.0",
        private: true,
        license,
        ...options,
      }),
    );
    write(`${dir}/LICENSE`, `${license}\n`);
    write(`${dir}/README.md`, `# ${name}\n`);
  }
  mkdirSync(join(root, "scripts"));
  for (const file of [
    "pre-release-check.sh",
    "check-english-only.mjs",
    "saika-suite.json",
    "saika-suite-version.mjs",
  ]) {
    copyFileSync(join(repoRoot, "scripts", file), join(root, "scripts", file));
  }
  write("package.json", JSON.stringify({ private: true, license: "MIT" }));
  for (const file of [
    "LICENSE",
    "README.md",
    "CONTRIBUTING.md",
    "CODE_OF_CONDUCT.md",
    "CHANGELOG.md",
  ]) {
    write(file, "Release documentation\n");
  }
  write("SECURITY.md", "Supported: 0.4.x\n");
  write(".gitignore", ".local/\n");
  for (const name of suite) pkg(name);
  pkg("nilay-about", { version: "0.1.0" });
  pkg("lighthouse-config", { version: "0.1.0" });
  pkg("eslint-config", {
    version: "1.0.0",
    private: false,
    publishConfig: { access: "public" },
  });
  pkg("stylelint-config", {
    version: "2.0.0",
    private: false,
    publishConfig: { access: "public" },
  });
  write("packages/saika-coach/.gitkeep", "");
  write("packages/saika-live/.gitkeep", "");
  assert.equal(spawnSync("git", ["init", "--quiet"], { cwd: root }).status, 0);
  function run({ security = false, ci = false, env = {} } = {}) {
    const result = spawnSync(
      "bash",
      [
        "scripts/pre-release-check.sh",
        "--ci",
        ...(ci ? [] : ["--skip-ci"]),
        ...(security
          ? ["--skip-publishing", "--skip-docs", "--skip-versions"]
          : ["--skip-security"]),
        "--skip-git",
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 30_000,
        env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir(), ...env },
      },
    );
    assert.ifError(result.error);
    return { status: result.status, output: result.stdout + result.stderr };
  }
  return { root, write, pkg, run };
}

for (const failure of [null, "rebuild", "test", "postinstall"]) {
  test(`restores Electron after Node tests (failure: ${failure ?? "none"})`, (t) => {
    const f = fixture(t);
    const bin = join(f.root, ".local/bin");
    for (const name of ["npm", "npx"]) {
      f.write(
        `.local/bin/${name}`,
        `#!/bin/sh
case "$1 $2" in
  "rebuild better-sqlite3"|"turbo test"|"run postinstall")
    echo "$1 $2" >> calls
    [ "$1" != "$FAIL" ] && [ "$2" != "$FAIL" ] || exit 1 ;;
esac
`,
      );
      chmodSync(join(bin, name), 0o755);
    }
    const result = f.run({
      ci: true,
      env: { PATH: `${bin}:${process.env.PATH}`, FAIL: failure ?? "" },
    });
    assert.deepEqual(
      readFileSync(join(f.root, "calls"), "utf8").trim().split("\n"),
      [
        "rebuild better-sqlite3",
        ...(failure === "rebuild" ? [] : ["turbo test"]),
        "run postinstall",
      ],
    );
    assert.equal(result.status, failure ? 1 : 0, result.output);
    if (failure) assert.match(result.output, /FAIL +CI \/ Unit tests/);
  });
}

test("accepts private websites and configs, independent versions, reserved directories and middle dots", (t) => {
  const f = fixture(t);
  f.write(
    "packages/saika-lane/src/label.ts",
    'export const label = "Lane · Score";\n',
  );
  f.write("packages/saika-vista/.local/note.md", "日本語のローカルメモ\n");
  const result = f.run();
  assert.equal(result.status, 0, result.output);
});

test("requires Apache-2.0 only for the Saika suite, Node and shared libraries", (t) => {
  const f = fixture(t);
  const independent = [
    "saika-node",
    "saika-ipc",
    "saika-platform",
    "saika-protocol",
    "saika-rules",
    "saika-updater",
  ];
  for (const name of independent) f.pkg(name, { license: "Apache-2.0" });
  const accepted = f.run();
  assert.equal(accepted.status, 0, accepted.output);

  for (const name of [...suite, ...independent])
    f.pkg(name, { license: "MIT" });
  f.pkg("saika-unknown", { license: "Apache-2.0" });
  const rejected = f.run();
  assert.equal(rejected.status, 1, rejected.output);
  assert.match(rejected.output, /FAIL +Publishing \/ License consistency/);
  for (const name of [...suite, ...independent]) {
    assert.ok(
      rejected.output.includes(`${name}: MIT (expected: Apache-2.0)`),
      rejected.output,
    );
  }
  assert.match(rejected.output, /saika-unknown: Apache-2\.0 \(expected: MIT\)/);
});

test("preserves Nilay software and content licenses without relaxing other packages", (t) => {
  const f = fixture(t);
  f.pkg("nilay-knowledge", {
    version: "0.1.0",
    license: "(MIT AND CC-BY-SA-4.0)",
  });
  const accepted = f.run();
  assert.equal(accepted.status, 0, accepted.output);

  f.pkg("nilay-knowledge", { license: "MIT" });
  const relicensed = f.run();
  assert.notEqual(relicensed.status, 0, relicensed.output);
  assert.match(relicensed.output, /nilay-knowledge: MIT/);

  f.pkg("nilay-knowledge", { license: "(MIT AND CC-BY-SA-4.0)" });
  f.pkg("saika-lane", { license: "(MIT AND CC-BY-SA-4.0)" });
  const unrelated = f.run();
  assert.notEqual(unrelated.status, 0, unrelated.output);
  assert.match(unrelated.output, /saika-lane: \(MIT AND CC-BY-SA-4\.0\)/);
});

test("rejects publishing the private Nilay About website", (t) => {
  const f = fixture(t);
  f.pkg("nilay-about", { version: "0.1.0", private: false });
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /FAIL +Publishing \/ Private package config/);
  assert.match(
    result.output,
    /nilay-about\/package\.json: private is not true/,
  );
});

test("fails both consistency checks if package metadata cannot be parsed", (t) => {
  const f = fixture(t);
  f.pkg("sample");
  f.write("packages/sample/package.json", "{");
  const result = f.run();
  assert.match(result.output, /FAIL +Publishing \/ License consistency/);
  assert.match(result.output, /FAIL +Versions \/ Author consistency/);
  assert.equal(result.status, 1, result.output);
});

test("requires Nilay About to retain its MIT license", (t) => {
  const f = fixture(t);
  f.pkg("nilay-about", { license: "(MIT AND CC-BY-SA-4.0)" });
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /FAIL +Publishing \/ License consistency/);
  assert.match(
    result.output,
    /nilay-about: \(MIT AND CC-BY-SA-4\.0\) \(expected: MIT\)/,
  );
});

const windowOptions =
  "const options = { nodeIntegration: false, contextIsolation: true, sandbox: true };\n";
const guard = "packages/saika-platform/src/protectWindow.ts";
// A window may reload the page it already shows.
const guardSource = [
  "export function protectWindow(window: BrowserWindow): void {",
  "  const { webContents } = window;",
  "  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));",
  "  webContents.on('will-navigate', (details) => details.url === webContents.getURL() || details.preventDefault());",
  "  webContents.on('will-attach-webview', (event) => event.preventDefault());",
  "  webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));",
  "  webContents.session.setPermissionCheckHandler(() => false);",
  "}",
  "",
];

const directorDocumentWindow =
  "packages/saika-director/src/main/modules/results-books/infra/ElectronResultsBookDocumentExporter.ts";
const directorDocumentWindowSource = [
  windowOptions.trimEnd(),
  "const preferences = { javascript: false };",
  "window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));",
  "window.webContents.on('will-navigate', (event) => event.preventDefault());",
  "",
];

const mqttClient =
  "packages/saika-lane/src/main/modules/mqtt/infra/MqttClientService.ts";
const mqttSchema =
  "packages/saika-director/src/shared/config/AppConfigSchema.ts";

function securityFixture(t) {
  const f = fixture(t);
  f.write(".gitignore", ".local/\n.next/\nout/\n");
  for (const file of [
    "packages/saika-director/src/main/main.ts",
    "packages/saika-director/src/main/infrastructure/window/WindowManager.ts",
  ]) {
    f.write(file, windowOptions);
  }
  for (const file of [
    "packages/saika-lane/src/main/createMainWindowOptions.ts",
    "packages/saika-lane/src/main/modules/report/infra/PrintWindowService.ts",
    "packages/saika-vista/src/main/main.ts",
    "packages/saika-vista/src/main/OutputWindows.ts",
  ]) {
    f.write(file, `${windowOptions}protectWindow(window);\n`);
  }
  f.write(mqttClient, "sanitizeBrokerUrl(options.brokerUrl);");
  f.write(mqttSchema, "if (url.username || url.password) throw new Error();");
  f.write(guard, guardSource.join("\n"));
  f.write(directorDocumentWindow, directorDocumentWindowSource.join("\n"));
  const bin = join(f.root, ".local/bin");
  // Isolate network/dependency scanners; the source-security functions are real.
  for (const [name, output] of [
    ["gitleaks", ""],
    ["osv-scanner", ""],
    ["npm", '{"metadata":{"vulnerabilities":{}}}'],
  ]) {
    f.write(`.local/bin/${name}`, `#!/bin/sh\nprintf '%s\\n' '${output}'\n`);
    chmodSync(join(bin, name), 0o755);
  }
  return {
    ...f,
    run: () =>
      f.run({ security: true, env: { PATH: `${bin}:${process.env.PATH}` } }),
  };
}

for (const file of [mqttClient, mqttSchema]) {
  test(`rejects a missing MQTT credential check input: ${file}`, (t) => {
    const f = securityFixture(t);
    rmSync(join(f.root, file));
    const result = f.run();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL +Security \/ MQTT credential leak/);
    assert.ok(result.output.includes(file), result.output);
  });
}

test("accepts guarded Vista windows with secure options", (t) => {
  const result = securityFixture(t).run();
  assert.equal(result.status, 0, result.output);
});

for (const [setting, insecure, message] of [
  [
    "nodeIntegration",
    "nodeIntegration: true",
    "nodeIntegration is set to true (must be false)",
  ],
  [
    "contextIsolation",
    "contextIsolation: false",
    "contextIsolation is set to false (must be true)",
  ],
  ["sandbox", "sandbox: false", "sandbox is set to false (must be true)"],
]) {
  for (const file of ["main.ts", "OutputWindows.ts"]) {
    test(`rejects Vista ${file} windows with ${setting} weakened`, (t) => {
      const f = securityFixture(t);
      const path = `packages/saika-vista/src/main/${file}`;
      f.write(
        path,
        `${windowOptions.replace(new RegExp(`${setting}: (true|false)`), insecure)}protectWindow(window);\n`,
      );
      const result = f.run();
      assert.equal(result.status, 1, result.output);
      assert.match(result.output, /FAIL +Security \/ Electron security/);
      assert.ok(result.output.includes(`${path}: ${message}`), result.output);
    });
  }
}

test("rejects Vista windows that are not passed to the window guard", (t) => {
  const f = securityFixture(t);
  f.write("packages/saika-vista/src/main/OutputWindows.ts", windowOptions);
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.ok(
    result.output.includes(
      "packages/saika-vista/src/main/OutputWindows.ts: windows are not passed to protectWindow",
    ),
    result.output,
  );
});

test("accepts the shared guard, which allows a window to reload its own page", (t) => {
  const f = securityFixture(t);
  assert.match(
    readFileSync(join(f.root, guard), "utf8"),
    /details\.url === webContents\.getURL\(\) \|\| details\.preventDefault\(\)/,
  );
  const result = f.run();
  assert.equal(result.status, 0, result.output);
});

for (const file of [
  "packages/saika-lane/src/main/createMainWindowOptions.ts",
  "packages/saika-lane/src/main/modules/report/infra/PrintWindowService.ts",
]) {
  test(`rejects the Lane window in ${file.split("/").at(-1)} when it is not passed to the window guard`, (t) => {
    const f = securityFixture(t);
    f.write(file, windowOptions);
    const result = f.run();
    assert.equal(result.status, 1, result.output);
    assert.ok(
      result.output.includes(
        `${file}: windows are not passed to protectWindow`,
      ),
      result.output,
    );
  });
}

for (const [method, problem] of [
  ["setWindowOpenHandler", "new windows are not denied"],
  ["will-navigate", "navigation is not prevented"],
  ["will-attach-webview", "webview attachment is not prevented"],
  ["setPermissionRequestHandler", "permission requests are not denied"],
  ["setPermissionCheckHandler", "permission checks are not denied"],
]) {
  test(`rejects a shared window guard when ${problem}`, (t) => {
    const f = securityFixture(t);
    f.write(
      guard,
      guardSource.filter((line) => !line.includes(method)).join("\n"),
    );
    const result = f.run();
    assert.equal(result.status, 1, result.output);
    assert.ok(result.output.includes(`${guard}: ${problem}`), result.output);
  });
}

test("rejects a missing shared window guard", (t) => {
  const f = securityFixture(t);
  rmSync(join(f.root, guard));
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.ok(
    result.output.includes(`${guard}: window guard file not found`),
    result.output,
  );
});

for (const [setting, insecure, message] of [
  [
    "nodeIntegration",
    "nodeIntegration: true",
    "nodeIntegration is set to true (must be false)",
  ],
  [
    "contextIsolation",
    "contextIsolation: false",
    "contextIsolation is set to false (must be true)",
  ],
  ["sandbox", "sandbox: false", "sandbox is set to false (must be true)"],
]) {
  test(`rejects the Director document window with ${setting} weakened`, (t) => {
    const f = securityFixture(t);
    f.write(
      directorDocumentWindow,
      directorDocumentWindowSource
        .join("\n")
        .replace(new RegExp(`${setting}: (true|false)`), insecure),
    );
    const result = f.run();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL +Security \/ Electron security/);
    assert.ok(
      result.output.includes(`${directorDocumentWindow}: ${message}`),
      result.output,
    );
  });
}

for (const [line, problem] of [
  [1, "JavaScript is not disabled"],
  [2, "new windows are not denied"],
  [3, "navigation is not prevented"],
]) {
  test(`rejects the Director document window when ${problem}`, (t) => {
    const f = securityFixture(t);
    f.write(
      directorDocumentWindow,
      directorDocumentWindowSource
        .filter((_, index) => index !== line)
        .join("\n"),
    );
    const result = f.run();
    assert.equal(result.status, 1, result.output);
    assert.ok(
      result.output.includes(`${directorDocumentWindow}: ${problem}`),
      result.output,
    );
  });
}

test("rejects the Director document window when JavaScript is enabled", (t) => {
  const f = securityFixture(t);
  f.write(
    directorDocumentWindow,
    directorDocumentWindowSource
      .join("\n")
      .replace("javascript: false", "javascript: true"),
  );
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.ok(
    result.output.includes(
      `${directorDocumentWindow}: JavaScript is not disabled`,
    ),
    result.output,
  );
});

test("rejects the Director document window when JavaScript is enabled beside a disabled mention", (t) => {
  const f = securityFixture(t);
  f.write(
    directorDocumentWindow,
    directorDocumentWindowSource
      .join("\n")
      .replace(
        "javascript: false",
        "javascript: true /* was javascript: false */",
      ),
  );
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.ok(
    result.output.includes(
      `${directorDocumentWindow}: JavaScript is not disabled`,
    ),
    result.output,
  );
});

test("rejects a missing Director document window", (t) => {
  const f = securityFixture(t);
  rmSync(join(f.root, directorDocumentWindow));
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.ok(
    result.output.includes(
      `${directorDocumentWindow}: window options file not found`,
    ),
    result.output,
  );
  assert.ok(
    !result.output.includes(`${directorDocumentWindow}: JavaScript`),
    result.output,
  );
});

test("security scans ignore local/build data but inspect nonignored new sources", (t) => {
  const f = securityFixture(t);
  const content =
    'const password = "fixture-credential-value"; const broker = "mqtt://operator:credential@broker.invalid"; const path = "/home/private-user/data"; const email = "private-user@company.invalid";\n';
  for (const file of [
    ".local/private.ts",
    "packages/saika-docs/.next/private.js",
    "packages/saika-docs/out/private.json",
  ]) {
    f.write(file, content);
  }
  let result = f.run();
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /private\.(ts|js|json)/);
  f.write("packages/saika-lane/src/new.ts", content);
  result = f.run();
  assert.equal(result.status, 1, result.output);
  for (const category of [
    "Hardcoded secrets",
    "Internal URLs/paths",
    "Personal info leak",
    "MQTT credential leak",
  ]) {
    assert.ok(
      result.output.includes(`FAIL  Security / ${category}`),
      result.output,
    );
  }
  assert.match(result.output, /packages\/saika-lane\/src\/new\.ts:1/);
  assert.doesNotMatch(
    result.output,
    /fixture-credential-value|private-user|operator:credential/,
  );
});

test("security scans retain tracked files that later match ignore rules", (t) => {
  const f = securityFixture(t);
  f.write(
    "packages/saika-lane/src/tracked.ts",
    'const token = "literal-credential";\n',
  );
  assert.equal(
    spawnSync("git", ["add", "packages/saika-lane/src/tracked.ts"], {
      cwd: f.root,
    }).status,
    0,
  );
  f.write(".gitignore", ".local/\npackages/saika-lane/src/tracked.ts\n");
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /FAIL +Security \/ Hardcoded secrets/);
  assert.match(result.output, /tracked\.ts:1/);
});

for (const [name, content] of [
  ["password", 'const password = "literal-credential";'],
  ["token", 'const options = { token: "literal-credential" };'],
  ["JSON", '{"api_key": "literal-credential"}'],
  ["template", "const secret = `literal-credential`;"],
  ["multiline", 'const secret =\n  "literal-credential";'],
  ["typed", 'const password: string | undefined = "literal-credential";'],
  ["suffix name", 'const client_secret = "literal-credential";'],
  ["dotted API key", 'api.key = "literal-credential";'],
  [
    "trailing comment",
    'const password = "literal-credential"; // configuration',
  ],
]) {
  test(`rejects nonempty static ${name} credentials without printing their value`, (t) => {
    const f = securityFixture(t);
    f.write(
      `packages/saika-lane/src/config.${name === "JSON" ? "json" : "ts"}`,
      content,
    );
    const result = f.run();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL +Security \/ Hardcoded secrets/);
    assert.match(
      result.output,
      /Static credential value: packages\/saika-lane\/src\/config\.(?:ts|json):1/,
    );
    assert.doesNotMatch(result.output, /literal-credential/);
  });
}

test("accepts runtime credentials, types, random generation, empty strings and comparisons", (t) => {
  const f = securityFixture(t);
  f.write(
    "packages/saika-lane/src/credentials.ts",
    [
      "interface Credentials { password: string; secret: string }",
      "function check(secret: string) { return secret === 'expected'; }",
      "const password = environment.PASSWORD;",
      "const token = document.cookie;",
      "const options = { password: credentials.password, secret: randomBytes(32).toString('base64url') };",
      "const empty = { password: '', token: \"\", secret: `` };",
      "const dynamic = { token: `Bearer ${runtimeToken}` };",
      "const secret = /password|authorization|cookie|token|secret/i;",
      "const label = reveal ? 'Hide pairing secret' : 'Show pairing secret';",
      "const kind = sensitive ? 'secret' : 'public';",
      "// const password = 'comment-example';",
      "/* const token = 'comment-example'; */",
    ].join("\n"),
  );
  const result = f.run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /PASS +Security \/ Hardcoded secrets/);
});

test("warns on synthetic test credentials and ignores masked MQTT userinfo", (t) => {
  const f = securityFixture(t);
  f.write(
    "packages/saika-director/tests/connection.test.ts",
    'const password = "test-password"; const broker = "mqtt://operator:password@localhost";\n',
  );
  f.write(
    "packages/saika-director/src/masked.ts",
    'const message = "Connected to mqtt://***@localhost";\n',
  );
  const result = f.run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /WARN +Security \/ Hardcoded secrets/);
  assert.match(result.output, /WARN +Security \/ MQTT credential leak/);
  assert.match(result.output, /connection\.test\.ts:1/);
  assert.doesNotMatch(
    result.output,
    /masked\.ts|test-password|operator:password/,
  );
});

test("warns on explicit LAN examples and test paths but rejects unexplained production endpoints", (t) => {
  const f = securityFixture(t);
  f.write(
    "packages/saika-docs/README.md",
    "For example, connect to mqtt://192.168.10.10:1883.\n",
  );
  f.write(
    "packages/saika-lane/src/Endpoint.tsx",
    '<input placeholder="http://192.168.1.20:4180" />;\n',
  );
  f.write(
    "packages/saika-lane/tests/path.test.ts",
    'const directory = "/home/saika/data"; const endpoint = "http://10.0.0.1";\n',
  );
  let result = f.run();
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /WARN +Security \/ Internal URLs\/paths/);
  for (const path of ["README.md:1", "Endpoint.tsx:1", "path.test.ts:1"]) {
    assert.ok(result.output.includes(path), result.output);
  }
  f.write(
    "packages/saika-lane/src/config.ts",
    'const endpoint = "http://10.24.30.40";\nconst directory = "/home/private-user/data";\n',
  );
  result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /FAIL +Security \/ Internal URLs\/paths/);
  assert.match(result.output, /config\.ts:1/);
  assert.match(result.output, /config\.ts:2/);
  assert.doesNotMatch(result.output, /10\.24\.30\.40|private-user/);
});

test("security scans fail closed when Git cannot enumerate files", (t) => {
  const f = securityFixture(t);
  rmSync(join(f.root, ".git"), { recursive: true });
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Unable to enumerate source files with Git/);
  for (const category of [
    "Hardcoded secrets",
    "Internal URLs/paths",
    "Personal info leak",
    "MQTT credential leak",
  ]) {
    assert.ok(
      result.output.includes(`FAIL  Security / ${category}`),
      result.output,
    );
  }
});

test("rejects non-private configs without public access", (t) => {
  const f = fixture(t);
  f.pkg("eslint-config", {
    private: false,
    publishConfig: { access: "restricted" },
  });
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /FAIL +Publishing \/ Public package config/);
});

for (const [file, check] of [
  ["LICENSE", "Publishing / Package LICENSE files"],
  ["README.md", "Docs / Package READMEs"],
]) {
  test(`rejects real packages missing ${file}`, (t) => {
    const f = fixture(t);
    rmSync(join(f.root, "packages/lighthouse-config", file));
    const result = f.run();
    assert.equal(result.status, 1, result.output);
    assert.ok(result.output.includes(`FAIL  ${check}`), result.output);
    assert.match(result.output, /packages\/lighthouse-config\//);
  });
}

for (const app of suite.filter((name) => name !== "saika-docs")) {
  test(`rejects Japanese text in ${app}`, (t) => {
    const f = fixture(t);
    f.write(`packages/${app}/src/label.ts`, 'export const label = "得点";\n');
    const result = f.run();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /FAIL +Docs \/ Japanese text/);
  });
}

test("rejects mismatched suite versions", (t) => {
  const f = fixture(t);
  f.pkg("saika-vista", { version: "0.3.0" });
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /FAIL +Versions \/ Suite versions/);
});

test("rejects missing suite packages", (t) => {
  const f = fixture(t);
  rmSync(join(f.root, "packages/saika-vista"), { recursive: true });
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /FAIL +Versions \/ Suite versions/);
});

test("fails the suite checks when the suite manifest is missing", (t) => {
  const release = fixture(t);
  rmSync(join(release.root, "scripts/saika-suite.json"));
  const releaseResult = release.run();
  assert.equal(releaseResult.status, 1, releaseResult.output);
  assert.match(releaseResult.output, /FAIL +Docs \/ Japanese text/);
  assert.match(releaseResult.output, /FAIL +Versions \/ Suite versions/);

  const security = securityFixture(t);
  rmSync(join(security.root, "scripts/saika-suite.json"));
  const securityResult = security.run();
  assert.equal(securityResult.status, 1, securityResult.output);
  assert.match(securityResult.output, /FAIL +Security \/ Electron security/);
  assert.match(
    securityResult.output,
    /Could not read the Electron window files from scripts\/saika-suite\.json/,
  );
});

test("rejects malformed suite manifests", (t) => {
  const f = fixture(t);
  f.write("packages/saika-vista/package.json", "{");
  const result = f.run();
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /FAIL +Versions \/ Suite versions/);
});

test("compares the tag and reports the original package names even without installed dependencies", (t) => {
  const f = fixture(t);
  const check = (...args) =>
    spawnSync(process.execPath, ["scripts/saika-suite-version.mjs", ...args], {
      cwd: f.root,
      encoding: "utf8",
    });
  assert.equal(check().stdout, "0.4.0\n");
  assert.equal(check("--tag", "v0.4.0").status, 0);
  assert.equal(check("--tag", "0.4.0").status, 0);
  const wrong = check("--tag", "v0.3.0");
  assert.equal(wrong.status, 1);
  assert.equal(
    wrong.stderr.trim(),
    "::error::Tag v0.3.0 does not match Saika Lane version 0.4.0",
  );
  f.pkg("saika-vista", { version: "0.3.0" });
  assert.equal(
    check("--tag", "v0.4.0").stderr.trim(),
    "::error::Tag v0.4.0 does not match Saika Vista version 0.3.0",
  );
  const details = "Lane (0.4.0), Director (0.4.0), Docs (0.4.0), Vista (0.3.0)";
  assert.equal(check().status, 1);
  assert.equal(
    check().stderr.trim(),
    "::error::Saika suite versions must match: " + details,
  );
  assert.equal(
    check("--canary").stderr.trim(),
    "Saika suite versions do not match: " + details,
  );
  f.pkg("saika-vista", { version: "" });
  assert.match(
    check("--report").stdout,
    /^FAIL[\s\S]*saika-vista: \(not set\)/,
  );
  rmSync(join(f.root, "packages/saika-docs"), { recursive: true });
  assert.match(check("--report").stdout, /saika-docs: \(not found\)/);
});
