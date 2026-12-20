import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser, edit, parseUtf8 } from "./support/parser.js";

function snapshot(node) {
  return [
    node.type,
    node.isNamed,
    node.isMissing,
    node.startIndex,
    node.endIndex,
    node.startPosition,
    node.endPosition,
    node.children.map((child, index) => [
      node.fieldNameForChild(index),
      snapshot(child),
    ]),
  ];
}

const continuedQuoteEscape = `${"\\".repeat(3)}\n"`;
const histories = [
  {
    name: "split and rejoin plain text with a reference and a continuation",
    source: "x=abc$def",
    edits: [
      ["$def", `\${name}def`],
      [`\${name}`, "$"],
      ["$d", "$\\\nd"],
      ["\\\n", ""],
    ],
  },
  {
    name: "editing past continued whitespace reclassifies the end of a value",
    source: "Libs: x \\\n #a",
    edits: [
      ["a", "b"],
      ["#b", "y"],
      ["y", "#note"],
      ["x", "x\\ "],
      ["#note", "z"],
    ],
  },
  {
    name: "removing the separator after a continuation exposes the internal name space",
    source: "! \\\n=1",
    edits: [
      ["1", "q"],
      ["=", "j"],
      ["j", "="],
    ],
  },
  {
    name: "extending a final backslash changes the outcome of the layout before it",
    source: "foo- \\\n \\",
    edits: [
      [" \\\n \\", " \\\n \\\n"],
      ["\\\n \\\n", "\\\n \\"],
      [" \\\n \\", " \\\n \\x"],
      ["x", "="],
      ["=", ""],
      ["-", ""],
    ],
  },
  {
    name: "a continuation separates adjacent invalid name ranges",
    source: "foo! $\\j=1",
    edits: [
      [" ", " \\\n"],
      ["\\\n", ""],
      ["$", "a"],
      ["a", "$"],
    ],
  },
  {
    name: "changing the keyword reclassifies an unchanged property value",
    source: `Name: foo >= \${v}, 'x y'\nLibs: -la`,
    edits: [
      ["Name", "Requires"],
      ["Requires", "Libs"],
      ["Libs", "Link.ABI"],
      ["Link.ABI", "Name"],
      [":", "="],
      ["=", ":"],
    ],
  },
  {
    name: "line joins and independent damage preserve the following entry",
    source: "Libs: -lfoo 'bar'\r\nRequires: abc >= 1\nv=ok",
    edits: [
      ["bar'", "bar"],
      ["1", ""],
      ["\r\n", "\\\r\n"],
      ["\\\r\n", "\n"],
      ["bar", "bar'"],
      [">= ", ">= 2"],
    ],
  },
  {
    name: "closing a reference reclassifies the preceding backslash",
    source: "Libs: \\${x /lib",
    edits: [
      ["x", "x}"],
      ["x}", "}"],
      ["}", "y}"],
      ["{", "\\\n{"],
      ["y}", "y"],
    ],
  },
  {
    name: "quoting or escaping whitespace inside braces forms a reference",
    source: `Cflags: a\${b c}d \${x}`,
    edits: [
      [" c", "\\ c"],
      ["\\ c", " c"],
      ["a", '"a'],
      ["d", 'd"'],
      ['"a', "a"],
      ["b", '"b'],
    ],
  },
  {
    name: "a later reference can close a quote across a continued flag line",
    source: `Cflags: \${x"} -I \\\n\${y"}\nLibs: -la`,
    edits: [
      ['y"', "y"],
      ["y", 'y"'],
      ["-I", "#"],
      ["#", "-I"],
      ["\\\n", "\n"],
      ["\n", "\\\n"],
      ['x"', 'x\\"'],
      ["Cflags", "Name"],
      ["Name", "Libs.private"],
    ],
  },
  {
    name: "changing a quote in a reference changes which later spaces split arguments",
    source: `Libs: \${x"}\${b c}\${y"} -lm\nCflags: -Iok`,
    edits: [
      ['x"', "x"],
      ["x", 'x\\"'],
      ['\\"', '"'],
      ["b c", 'b" c'],
      ['b" c', "b c"],
      [": ", ': "'],
      [`\${b c}`, ' "'],
      ['} "', '}\\"'],
      ['}\\"', '}"'],
      ['}"', '}\\\n "'],
    ],
  },
  {
    name: "editing the initial quote reclassifies split dollars, delimiters and reference names",
    source: `v="$"{x"}$"\${y}"\nw=\${z}`,
    edits: [
      ['="', "="],
      ["=", "='"],
      ["='", '="'],
      ["x", ""],
      ['{"', '{\\"'],
      ['\\"', continuedQuoteEscape],
      ['\n"', '\nx"'],
      ['\nx"', '\n"'],
      [continuedQuoteEscape, '\\"'],
      ['\\"', 'a"b'],
      ['$"$', '$"\\\n$'],
      ['$"\\\n$', "$$"],
    ],
  },
  {
    name: "closing a reference after several openers invalidates the entire lookahead",
    source: `v=\${a\${b\\\n\${c\nw=\${v}`,
    edits: [
      ["c", "c}"],
      ["a", "a}"],
      ["c}", "c"],
      ["a}", "a"],
      ["\\\n", "\n"],
      ["b", "b}"],
    ],
  },
  {
    name: "a NUL moves the rest of its logical line between an item and ignored text",
    source: "Libs: -l'a\\\nb' # c\nv=d",
    edits: [
      ["b", "\0b"],
      ["#", "$"],
      ["\\\n", "\n"],
      ["\0", ""],
      ["\n", "\\\n"],
      ["Libs", "\0Libs"],
      ["\0", "#\0"],
      ["#", ""],
      ["\0", ""],
    ],
  },
  {
    name: "an edit after a final backslash changes the preceding layout and missing version",
    source: "Requires: foo >= \\\n \\",
    edits: [
      ["\n \\", "\n \\\\"],
      ["\\\\", "\\x"],
      ["x", ""],
      ["\n \\", "\n \\\n2"],
      ["\n2", ""],
      [">=", "1"],
    ],
  },
  {
    name: "completing or breaking a surrogate pair reclassifies the text before it",
    source: "a!\ud83dx=b\ud83dy\nLibs: \\\ud83dz",
    edits: [
      ["x", "\ude00"],
      ["y", "\ude00"],
      ["z", "\ude00"],
      ["\ude00", "x"],
      ["\ude00", "y"],
      ["\ude00", "z"],
    ],
  },
  {
    name: "an insertion after an incomplete comparison changes only the missing version",
    source: "Requires: a >=",
    edits: [
      [">=", ">=\n"],
      ["\n", ""],
      [">=", ">= 2"],
      [" 2", " "],
      [" ", "\t"],
    ],
  },
];

for (const { name, source, edits } of histories) {
  test(name, () => {
    const parser = createParser();
    let tree = parser.parse(source);
    for (const [removed, inserted] of edits) {
      const input = tree.rootNode.text;
      const index = input.indexOf(removed);
      assert.notEqual(index, -1, removed);
      tree = edit(parser, tree, index, removed, inserted);
      const next =
        input.slice(0, index) + inserted + input.slice(index + removed.length);
      const fresh = parser.parse(next);
      assert.equal(fresh.rootNode.hasError, false, next);
      assert.deepEqual(snapshot(tree.rootNode), snapshot(fresh.rootNode), next);
    }
  });
}

test("replacing a UTF-8 continuation byte extends the preceding invalid range", () => {
  const initial = Buffer.from([0x78, 0x3d, 0xff, 0xc3, 0xa9, 0x79]);
  const edited = Buffer.from([0x78, 0x3d, 0xff, 0xc3, 0x78, 0x79]);
  const fresh = parseUtf8(edited);
  assert.match(fresh, /0:2 +- 0:4 +invalid_encoding/);
  assert.equal(parseUtf8(initial, "4 1 x"), fresh);
});
