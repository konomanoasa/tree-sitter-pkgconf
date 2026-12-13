import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-pkgconf";
import Parser from "tree-sitter";
import { runTreeSitter } from "../scripts/tree-sitter.js";
import { createParser } from "./support/parser.js";

test("only source leaves are captured across invalid names, missing versions, ignored text and unclosed quotes", () => {
  const segments = [
    ["comment", "# probe"],
    ["", "\n"],
    ["variable", "pre"],
    ["", "-"],
    ["variable", "fix"],
    ["operator", "="],
    ["string", "/opt"],
    ["", "\n"],
    ["variable", "v"],
    ["operator", "="],
    ["punctuation.delimiter", '"'],
    ["punctuation.special", "$"],
    ["punctuation.delimiter", '"'],
    ["punctuation.special", "{"],
    ["variable", "pre"],
    ["punctuation.delimiter", '"'],
    ["variable", "fix"],
    ["string.escape", '\\"'],
    ["punctuation.special", "}"],
    ["punctuation.delimiter", '"'],
    ["", "\n"],
    ["property", "Link.ABI"],
    ["punctuation.delimiter", ":"],
    ["", " "],
    ["constant", "c++"],
    ["", "\n"],
    ["property", "Requires"],
    ["punctuation.delimiter", ":"],
    ["", " "],
    ["module", "foo"],
    ["", " "],
    ["operator", "="],
    ["", " "],
    ["string", "1.2"],
    ["punctuation.delimiter", ","],
    ["", " "],
    ["module", "bar"],
    ["", " "],
    ["operator", ">="],
    ["", "\0#"],
    ["punctuation.special", "\\\n"],
    ["", "x\nunknown\n"],
    ["property", "Libs"],
    ["punctuation.delimiter", ":"],
    ["", " "],
    ["string", "-L"],
    ["punctuation.special", "${"],
    ["variable", "prefix"],
    ["punctuation.special", "}"],
    ["string", "/lib"],
    ["punctuation.special", "\\\n"],
    ["", " "],
    ["punctuation.delimiter", '"'],
    ["string", "x"],
    ["string.escape", "\\#"],
    ["string", "y"],
    ["", "\\"],
  ];
  const input = segments.map(([, text]) => text).join("");
  const parser = createParser();
  const query = new Parser.Query(language, language.HIGHLIGHTS_QUERY);
  const root = parser.parse(input).rootNode;
  const actual = Array(input.length).fill("");
  for (const { node, name } of query.captures(root)) {
    assert.equal(node.childCount, 0, node.type);
    actual.fill(name, node.startIndex, node.endIndex);
  }
  assert.deepEqual(
    actual,
    segments.flatMap(([name, text]) => Array(text.length).fill(name)),
  );
});

test("the CLI highlighter accepts the configured Tree-sitter and Neovim captures", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "pkgconf-highlights-"));
  const dir = scratch.path;
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ "parser-directories": [dir] }));
  const names = JSON.parse(readFileSync(".tsqueryrc.json", "utf8"))
    .valid_captures.highlights;
  const captures = join(dir, "captures.txt");
  writeFileSync(captures, Object.keys(names).join("\n"));
  const result = runTreeSitter(
    [
      "highlight",
      "--check",
      "--quiet",
      "--grammar-path",
      ".",
      "--config-path",
      config,
      "--captures-path",
      captures,
    ],
    { input: "Libs: -lm" },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stderr, /non-standard highlight capture/i);
});
