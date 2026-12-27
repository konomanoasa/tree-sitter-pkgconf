import assert from "node:assert/strict";
import { test } from "node:test";
import language from "@konomanoasa/tree-sitter-pkgconf";
import { createParser, parseUtf8 } from "./support/parser.js";

test("each uninterrupted text run is one source leaf", () => {
  const parser = createParser();
  for (const [prefix, text, suffix, type] of [
    ["x=", "abc$def", "", "value_text"],
    ["prefix=", "C:\\foo\\bar", "", "value_text"],
    ["Name: ", "a$b\\c", "", "value_text"],
    ['v="', "abc\\\\def", '"', "value_text"],
    ['Cflags: "', "abc\\ndef", '"', "fragment_text"],
    ["Cflags: ", "-Da$b", "", "fragment_text"],
    ["Requires: ", "a$b", " >= 1", "key_text"],
    ["Requires: pkg >= ", "1\\x$z", "", "version_text"],
    ["Link.ABI: ", "a\\b$c", "", "tag_text"],
    [`v=\${`, "a\\b$c", "}", "variable_name"],
    ["#", "a\\b$c", "", "comment_text"],
    ["v=1", "\0a\\b$c", "", "ignored_text"],
  ]) {
    const source = prefix + text + suffix;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.equal(root.descendantsOfType("syntax_issue").length, 0, source);
    const leaves = root.descendantsOfType(type);
    assert.deepEqual(
      leaves.map((n) => [n.childCount, n.startIndex, n.endIndex, n.text]),
      [[0, prefix.length, prefix.length + text.length, text]],
      source,
    );
  }
});

test("literal text stops at escapes, references and continuations", () => {
  const parts = [
    ["value_text", "a$b"],
    ["escape", "\\#"],
    ["value_text", "c\\d"],
    ["variable_reference", `\${root}`],
    ["line_continuation", "\\\r\n"],
    ["value_text", "末$z"],
  ];
  const source = `Description: ${parts.map(([, text]) => text).join("")}`;
  const root = createParser().parse(source).rootNode;
  assert.equal(root.hasError, false);
  const literal = root.firstNamedChild?.childForFieldName("value");
  assert.equal(literal?.type, "literal");
  const actual = literal.children.map((child) => [child.type, child.text]);
  assert.deepEqual(actual, parts);
});

test("continuations separate literal runs on both sides", () => {
  const root = createParser().parse("prefix=ab$c\\\nd\\ef").rootNode;
  const value = root.firstNamedChild?.childForFieldName("value");
  assert.ok(value);
  assert.deepEqual(
    value.children.map((n) => [n.type, n.text, n.childCount]),
    [
      ["value_text", "ab$c", 0],
      ["line_continuation", "\\\n", 0],
      ["value_text", "d\\ef", 0],
    ],
  );
});

test("trailing padding before a continuation stays outside the last text leaf", () => {
  const root = createParser().parse("x=foo \\\n  # comment").rootNode;
  const text = root.descendantsOfType("value_text");
  assert.deepEqual(
    text.map((n) => [n.text, n.startIndex, n.endIndex]),
    [["foo", 2, 5]],
  );
});

test("BOM, NUL and undecodable bytes retain original source positions", () => {
  const input = Buffer.concat([
    Buffer.from("\uFEFFx=左\0"),
    Buffer.from([0xff, 0xfe]),
    Buffer.from("右\r\ny=1"),
  ]);
  const ranges = parseUtf8(input)
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/ +/))
    .filter((parts) =>
      ["name_text", "value_text", "ignored_text", "invalid_encoding"].includes(
        parts[3],
      ),
    )
    .map(([start, , end, type]) => [type, start, end]);
  assert.deepEqual(ranges, [
    ["name_text", "0:3", "0:4"],
    ["value_text", "0:5", "0:8"],
    ["ignored_text", "0:8", "0:9"],
    ["invalid_encoding", "0:9", "0:11"],
    ["ignored_text", "0:11", "0:14"],
    ["name_text", "1:0", "1:1"],
    ["value_text", "1:2", "1:3"],
  ]);
});

test("unpaired surrogates are undecodable in names, values, escapes and comments", () => {
  const input =
    "a!\ud83d=b\ude00\ud83d\u{1f600}\nLibs: \\\ude00 '\ud83d'#\ude00c";
  const root = createParser().parse(input).rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root
      .descendantsOfType([
        "name_text",
        "invalid_name_character",
        "value_text",
        "fragment_text",
        "comment_text",
        "invalid_encoding",
      ])
      .map((n) => [n.type, n.startIndex, n.endIndex]),
    [
      ["name_text", 0, 1],
      ["invalid_name_character", 1, 2],
      ["invalid_encoding", 2, 3],
      ["value_text", 4, 5],
      ["invalid_encoding", 5, 7],
      ["value_text", 7, 9],
      ["name_text", 10, 14],
      ["fragment_text", 16, 17],
      ["invalid_encoding", 17, 18],
      ["invalid_encoding", 20, 21],
      ["invalid_encoding", 23, 24],
      ["comment_text", 24, 25],
    ],
  );
});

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

test("UTF-16 buffer boundaries inside a surrogate pair keep its classification and ranges", () => {
  const parser = createParser();
  const types = [
    "name_text",
    "invalid_name_character",
    "value_text",
    "escape",
    "comment_text",
    "invalid_encoding",
  ];
  for (const { source, expected } of [
    { source: "#a日本😀e\u0301z\n", expected: [["comment_text", 1, 9]] },
    {
      source: "😀=1",
      expected: [
        ["invalid_name_character", 0, 2],
        ["value_text", 3, 4],
      ],
    },
    {
      source: "a!😀b=1",
      expected: [
        ["name_text", 0, 1],
        ["invalid_name_character", 1, 4],
        ["name_text", 4, 5],
        ["value_text", 6, 7],
      ],
    },
    {
      source: "v=\ude00\ud83d😀",
      expected: [
        ["name_text", 0, 1],
        ["invalid_encoding", 2, 4],
        ["value_text", 4, 6],
      ],
    },
    {
      source: "Libs: \\😀",
      expected: [
        ["name_text", 0, 4],
        ["escape", 6, 9],
      ],
    },
  ]) {
    for (let bufferSize = 2; bufferSize <= source.length + 1; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.equal(root.hasError, false, source);
      assert.deepEqual(
        root
          .descendantsOfType(types)
          .map((n) => [n.type, n.startIndex, n.endIndex]),
        expected,
        `${JSON.stringify(source)} with bufferSize ${bufferSize}`,
      );
    }
  }
});
