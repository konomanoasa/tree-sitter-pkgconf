import assert from "node:assert/strict";
import { after } from "node:test";
import Parser from "tree-sitter";
import language from "../../bindings/node/index.js";
import { buildParser, createTreeSitter } from "../../scripts/tree-sitter.js";

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

function point(source, index) {
  const lines = source.slice(0, index).split("\n");
  return { row: lines.length - 1, column: lines.at(-1).length };
}

function editTree(tree, source, startIndex, deleteCount, insert) {
  const oldEndIndex = startIndex + deleteCount;
  assert.ok(
    startIndex >= 0 && deleteCount >= 0 && oldEndIndex <= source.length,
  );
  const newEndIndex = startIndex + insert.length;
  const next = source.slice(0, startIndex) + insert + source.slice(oldEndIndex);
  tree.edit({
    startIndex,
    oldEndIndex,
    newEndIndex,
    startPosition: point(source, startIndex),
    oldEndPosition: point(source, oldEndIndex),
    newEndPosition: point(next, newEndIndex),
  });
  return next;
}

export function edit(parser, tree, startIndex, removed, inserted) {
  const source = tree.rootNode.text;
  assert.equal(source.slice(startIndex, startIndex + removed.length), removed);
  const next = editTree(tree, source, startIndex, removed.length, inserted);
  return parser.parse(next, tree);
}

let runner;
let library;
after(() => runner?.close());

export function parseUtf8(input, ...edits) {
  runner ??= createTreeSitter();
  library ??= buildParser(runner);
  const result = runner.run(
    [
      "parse",
      "--lib-path",
      library,
      "--lang-name",
      "pkgconf",
      "--encoding",
      "utf8",
      "--cst",
      ...edits.flatMap((edit) => ["--edits", edit]),
    ],
    { input },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}
