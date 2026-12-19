import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  configuration,
  execute,
  referencePlatform,
  root,
  unpackNpmArchive,
} from "./support/build.js";

test("npm metadata matches the grammar, lockfile and license", {
  skip: !referencePlatform,
}, () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const lock = JSON.parse(
    readFileSync(join(root, "package-lock.json"), "utf8"),
  );
  const { metadata, grammars, bindings } = configuration;
  assert.equal(pkg.name, "@konomanoasa/tree-sitter-pkgconf");
  for (const key of ["version", "description", "license"])
    assert.equal(pkg[key], metadata[key], key);
  assert.equal(pkg.repository, `git+${metadata.links.repository}.git`);
  assert.equal(lock.packages[""].name, pkg.name);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.ok(
    readFileSync(join(root, "LICENSE"), "utf8").startsWith(
      `${pkg.license} License`,
    ),
  );
  assert.deepEqual(
    Object.keys(bindings)
      .filter((name) => bindings[name])
      .sort(),
    ["node", "python", "rust"],
  );
  const [grammar] = grammars;
  assert.equal(grammar.highlights, "queries/highlights.scm");
  assert.deepEqual(grammar["external-files"], ["src/tokens.h"]);
});

test("Grammar names, scopes, paths and file types match the supported languages", () => {
  assert.deepEqual(
    configuration.grammars.map(
      ({ name, scope, path, "file-types": fileTypes }) => [
        name,
        scope,
        path,
        fileTypes,
      ],
    ),
    [["pkgconf", "source.pkgconf", ".", ["pc"]]],
  );
});

function checkGenerated(directory, expectedStatus) {
  return execute(
    process.execPath,
    ["scripts/check-generated.js"],
    directory,
    expectedStatus,
  ).stderr;
}

test("generation reports stale and missing files without rewriting them", {
  skip: !referencePlatform,
}, () => {
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  using scratch = mkdtempDisposableSync(join(cache, "generated-check-"));
  for (const path of [
    "grammar.js",
    "package.json",
    "scripts",
    "src",
    "tree-sitter.json",
  ])
    cpSync(join(root, path), join(scratch.path, path), { recursive: true });

  checkGenerated(scratch.path, 0);
  const stalePath = join("src", "node-types.json");
  const missingPath = join("src", "parser.c");
  const expected = `${readFileSync(join(scratch.path, stalePath), "utf8")}\n`;
  appendFileSync(join(scratch.path, stalePath), "\n");
  unlinkSync(join(scratch.path, missingPath));
  const diagnostic = checkGenerated(scratch.path, 1);
  assert.ok(diagnostic.includes(stalePath), diagnostic);
  assert.ok(diagnostic.includes(missingPath), diagnostic);
  assert.equal(readFileSync(join(scratch.path, stalePath), "utf8"), expected);
  assert.equal(existsSync(join(scratch.path, missingPath)), false);
});

test("fuzz-all reports failed corpus cases and CLI failures", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "pkgconf-fuzz-exit-#-"));
  const preload = join(scratch.path, "cli.mjs");
  const timeoutMs = 60_000;
  const script = join(root, "scripts", "tree-sitter.js");
  const fixtures = [
    {
      name: "successful CLI output",
      status: 0,
      stdout: "0 test_language corpus tests failed fuzzing\n",
      stderr: "",
      expectedStatus: 0,
    },
    {
      name: "failed fuzz case with successful CLI exit status",
      status: 0,
      stdout: "1 test_language corpus tests failed fuzzing\n",
      stderr: "",
      expectedStatus: 1,
    },
    {
      name: "failed CLI exit status",
      status: 1,
      stdout: "",
      stderr: "fuzz command failed\n",
      expectedStatus: 1,
    },
    {
      name: "signal termination retains its cause",
      status: null,
      signal: "SIGTERM",
      stdout: "fuzz progress\n",
      stderr: "",
      expectedStatus: 1,
      expectedDiagnostic: "Tree-sitter CLI terminated by SIGTERM.\n",
    },
    {
      name: "timeout retains the captured output",
      status: null,
      signal: "SIGKILL",
      error: { code: "ETIMEDOUT", message: "spawnSync tree-sitter ETIMEDOUT" },
      stdout: "fuzz progress\n",
      stderr: "fuzz log\n",
      expectedStatus: 1,
      expectedDiagnostic: "spawnSync tree-sitter ETIMEDOUT\n",
    },
  ];
  for (const fixture of fixtures) {
    writeFileSync(
      preload,
      `
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const fixture = ${JSON.stringify(fixture)};
if (fixture.error) {
  fixture.error = Object.assign(new Error(fixture.error.message), fixture.error);
}
childProcess.spawnSync = (_command, arguments_) => {
  if (arguments_.includes("build")) return {status: 0};
  if (arguments_.includes("fuzz")) return fixture;
  throw new Error("unexpected CLI invocation");
};
syncBuiltinESMExports();
`,
    );
    const result = spawnSync(
      process.execPath,
      ["--import", pathToFileURL(preload).href, script, "fuzz-all"],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
      },
    );
    assert.ifError(result.error);
    assert.equal(
      result.status,
      fixture.expectedStatus,
      `${fixture.name}\n${result.stdout}${result.stderr}`,
    );
    assert.equal(
      result.stdout,
      fixture.stdout,
      `${fixture.name}: CLI stdout differs`,
    );
    assert.equal(
      result.stderr,
      fixture.stderr + (fixture.expectedDiagnostic ?? ""),
      `${fixture.name}: CLI stderr differs`,
    );
  }
});

test("the npm archive reproduces all generated parser files", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "pkgconf-archive-"));
  const source = unpackNpmArchive(scratch.path);
  const modules = join(scratch.path, "node_modules");
  mkdirSync(modules);
  symlinkSync(
    dirname(fileURLToPath(import.meta.resolve("tree-sitter-cli/package.json"))),
    join(modules, "tree-sitter-cli"),
    "junction",
  );
  const check = join("scripts", "check-generated.js");
  cpSync(join(root, check), join(source, check));
  checkGenerated(source, 0);
});
