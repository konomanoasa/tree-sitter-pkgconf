import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-pkgconf";
import { createParser } from "./support/parser.js";

test("public fields agree with metadata and issues retain only the cause range", () => {
  const input = `foo-bar=x\n=y\nRequires: a >\nCflags: \${x"}\nLibs: 'q`;
  const root = createParser().parse(input).rootNode;
  const issues = root.descendantsOfType("syntax_issue");
  assert.equal(root.hasError, false);
  assert.deepEqual(
    issues.map((n) => [n.parent?.type, n.text, n.firstNamedChild?.type]),
    [
      ["name", "-", "invalid_syntax"],
      ["variable_definition", "", "invalid_syntax"],
      ["package_spec", "", "invalid_syntax"],
      ["fragment_list", "", "invalid_syntax"],
      ["single_quoted", "", "incomplete_syntax"],
    ],
  );
  for (const issue of issues) {
    const owner = issue.parent;
    assert.ok(owner);
    assert.equal(owner.childForFieldName("issue")?.id, issue.id);
    const metadata = language.nodeTypeInfo.find((n) => n.type === owner.type);
    assert.ok(metadata && "fields" in metadata);
    assert.deepEqual(metadata.fields.issue.types, [
      { type: "syntax_issue", named: true },
    ]);
    const outcome = issue.firstNamedChild;
    assert.ok(outcome);
    for (const n of [outcome, outcome.firstNamedChild]) {
      assert.equal(n?.startIndex, issue.startIndex);
      assert.equal(n?.endIndex, issue.endIndex);
    }
  }
});

test("the issue field finds a direct issue and never the issue of a child", () => {
  const parser = createParser();
  const reference = `\${x\ud83d}`;
  for (const [prefix, suffix, type] of [
    ["v=", "", "variable_value"],
    ['v="', '"', "variable_value"],
    ["Name: ", "", "literal"],
    ["Libs: ", "", "fragment"],
    ["Libs: '", "'", "single_quoted"],
    ['Libs: "', '"', "double_quoted"],
    ["Requires: ", "", "package_key"],
    ["Requires: a >= ", "", "package_version"],
    ["Link.ABI: ", "", "abi_tag"],
  ]) {
    for (const { content, direct } of [
      { content: reference, direct: null },
      { content: `a${reference}`, direct: null },
      { content: `a${reference}${reference}b`, direct: null },
      { content: `${reference}\ud83db`, direct: 5 },
      { content: `a${reference}b\ud83d${reference}`, direct: 7 },
    ]) {
      const source = prefix + content + suffix;
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, source);
      const [owner] = root.descendantsOfType(type);
      assert.equal(
        owner.childForFieldName("issue")?.startIndex ?? null,
        direct === null ? null : prefix.length + direct,
        source,
      );
    }
  }
  const { rootNode } = parser.parse("Libs: 'a");
  const [fragment] = rootNode.descendantsOfType("fragment");
  const [quoted] = rootNode.descendantsOfType("single_quoted");
  assert.equal(fragment.childForFieldName("issue"), null);
  assert.equal(quoted.childForFieldName("issue")?.startIndex, 8);
});
