import assert from "node:assert/strict";
import { after } from "node:test";
import language from "@konomanoasa/tree-sitter-pkgconf";
import Parser from "tree-sitter";
import { createTreeSitter } from "../../scripts/tree-sitter.js";

const runner = createTreeSitter();
after(() => runner.close());

export function createParser() {
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

export function parseUtf8(input, ...edits) {
  const result = runner.run(
    [
      "parse",
      "--grammar-path",
      ".",
      "--encoding",
      "utf8",
      "--cst",
      ...edits.flatMap((edit) => ["--edits", edit]),
    ],
    { input },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}

function point(source, index) {
  const lines = source.slice(0, index).split("\n");
  return { row: lines.length - 1, column: lines.at(-1).length };
}

export function edit(parser, tree, startIndex, removed, inserted) {
  const source = tree.rootNode.text;
  const oldEndIndex = startIndex + removed.length;
  assert.equal(source.slice(startIndex, oldEndIndex), removed);
  const next =
    source.slice(0, startIndex) + inserted + source.slice(oldEndIndex);
  const newEndIndex = startIndex + inserted.length;
  tree.edit({
    startIndex,
    oldEndIndex,
    newEndIndex,
    startPosition: point(source, startIndex),
    oldEndPosition: point(source, oldEndIndex),
    newEndPosition: point(next, newEndIndex),
  });
  return parser.parse(next, tree);
}
