import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "./support/cst.js";
import { createParser, edit, parseUtf8 } from "./support/parser.js";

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
    const expectedTree = snapshot(parser.parse(source).rootNode);
    for (let bufferSize = 2; bufferSize <= source.length + 1; bufferSize++) {
      const root = parser.parse(source, null, { bufferSize }).rootNode;
      assert.deepEqual(
        snapshot(root),
        expectedTree,
        JSON.stringify({ source, bufferSize }),
      );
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

test("a NUL outside a comment ends its item and ignores the rest of the logical line", () => {
  const parser = createParser();
  for (const { line, types, reason } of [
    { line: "\0v=1", types: ["ignored_suffix"] },
    { line: " \t\0#", types: ["ignored_suffix"] },
    { line: "x=a \0 #b", types: ["variable_definition", "ignored_suffix"] },
    { line: `x=\${a\0}`, types: ["variable_definition", "ignored_suffix"] },
    { line: "# a\0b", types: ["comment"] },
    { line: "x=a # b\0c", types: ["variable_definition", "comment"] },
    {
      line: "v\0=1",
      types: ["entry", "ignored_suffix"],
      reason: "missing_separator",
    },
    {
      line: "Provides: a >= \0b",
      types: ["property", "ignored_suffix"],
      reason: "missing_version",
    },
    {
      line: `Libs: "a\0b"`,
      types: ["property", "ignored_suffix"],
      reason: "missing_quote",
    },
    {
      line: 'Libs: "a\\\0b"',
      types: ["property", "ignored_suffix"],
      reason: "missing_quote",
    },
    {
      line: "Libs: 'a\\\0b'",
      types: ["property", "ignored_suffix"],
      reason: "missing_quote",
    },
    {
      line: "Libs: a\\ \0b",
      types: ["property", "ignored_suffix"],
      reason: "dangling_escape",
    },
  ]) {
    for (const { tail, following } of [
      { tail: "", following: [] },
      { tail: "\\", following: [] },
      { tail: "\\\ny=2", following: [] },
      { tail: "\\\\\ny=2", following: ["variable_definition"] },
      { tail: "\ny=2", following: ["variable_definition"] },
    ]) {
      const source = `${line}${tail}`;
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, source);
      assert.deepEqual(
        root.namedChildren.map((node) => node.type),
        [...types, ...following],
        source,
      );
      assert.equal(
        root.namedChild(types.length - 1)?.endIndex,
        following.length ? source.lastIndexOf("\n") : source.length,
        source,
      );
      assert.deepEqual(
        root
          .descendantsOfType("syntax_issue")
          .map(({ firstNamedChild: outcome }) => [
            outcome?.type,
            outcome?.firstNamedChild?.type,
          ]),
        reason ? [["invalid_syntax", reason]] : [],
        source,
      );
    }
  }
});

test("appending a NUL makes only the unpaired final fragment backslash invalid", () => {
  const parser = createParser();
  for (const count of [1, 2, 3, 4]) {
    const source = `Cflags: a${"\\".repeat(count)}`;
    const tree = parser.parse(source);
    assert.equal(
      tree.rootNode.descendantsOfType("syntax_issue").length,
      0,
      source,
    );
    const end = source.length;
    const root = edit(parser, tree, end, "", "\0").rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root
        .descendantsOfType("syntax_issue")
        .map((issue) => [
          issue.parent?.type,
          issue.firstNamedChild?.type,
          issue.firstNamedChild?.firstNamedChild?.type,
          issue.startIndex,
          issue.endIndex,
        ]),
      count % 2
        ? [["fragment", "invalid_syntax", "dangling_escape", end - 1, end]]
        : [],
      source,
    );
    assert.equal(root.lastNamedChild?.type, "ignored_suffix", source);
    assert.equal(root.lastNamedChild?.text, "\0", source);
  }
});
