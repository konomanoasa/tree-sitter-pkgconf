import assert from "node:assert/strict";
import { test } from "node:test";
import { createParser, edit } from "./support/parser.js";

for (const [ending, outcome] of [
  ["", "incomplete_syntax"],
  ["\r", "invalid_syntax"],
  ["\n", "invalid_syntax"],
  ["\r\n", "invalid_syntax"],
  ["# comment", "invalid_syntax"],
]) {
  test(`missing separator before ${JSON.stringify(ending)} has a zero-width range`, () => {
    const root = createParser().parse(`v  ${ending}`).rootNode;
    assert.equal(root.hasError, false);
    const issue = root.firstNamedChild?.childForFieldName("issue");
    assert.ok(issue);
    assert.equal(issue.firstNamedChild?.type, outcome);
    assert.deepEqual([issue.startIndex, issue.endIndex], [3, 3]);
  });
}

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

for (const newline of ["\n", "\r", "\r\n"]) {
  test(`backslash parity controls ${JSON.stringify(newline)} in values and comments`, () => {
    const parser = createParser();
    for (const prefix of ["v=a", "# note"]) {
      for (const count of [1, 2, 3, 4]) {
        const input = `${prefix}${"\\".repeat(count)}${newline}y=yes`;
        const root = parser.parse(input).rootNode;
        assert.equal(root.hasError, false, input);
        assert.equal(root.namedChildCount, count % 2 ? 1 : 2, input);
        assert.equal(
          root.descendantsOfType("line_continuation").length,
          count % 2,
          input,
        );
      }
    }
  });
}

test("a closing brace converts literal text back into a reference without changing the next property", () => {
  const parser = createParser();
  const source = `libdir=\${prefix}/lib\nName: demo`;
  const start = source.indexOf("}");
  let tree = parser.parse(source);
  for (const [removed, inserted, count] of [
    ["}", "", 0],
    ["", "}", 1],
  ]) {
    tree = edit(parser, tree, start, removed, inserted);
    const root = tree.rootNode;
    assert.equal(root.hasError, false);
    assert.equal(root.descendantsOfType("variable_reference").length, count);
    assert.equal(root.descendantsOfType("syntax_issue").length, 0);
    assert.equal(root.lastNamedChild?.type, "property");
    assert.equal(root.lastNamedChild?.text, "Name: demo");
  }
});

test("only the last backslash before a value quote escapes it, including inside a reference", () => {
  const parser = createParser();
  for (const quote of ['"', "'"]) {
    for (const [before, after, owner] of [
      ["a", "b", "variable_value"],
      [`\${`, "}", "variable_reference"],
    ]) {
      const start = `v=${quote}${before}`;
      const escaped = `\\${quote}`;
      const join = "\\\r\n\\\n";
      for (const [slashes, gap, expected] of [
        ["\\", "", [escaped]],
        ["\\\\", "", [escaped]],
        ["\\\\\\", "", [escaped]],
        ["\\\\\\\\", "", [escaped]],
        ["\\\\", join, ["\\", quote]],
        ["\\\\\\\\", join, ["\\", quote]],
        ["\\\\", `${join}x`, []],
      ]) {
        const source = `${start}${slashes}${gap}${quote}${after}${quote}c`;
        const root = parser.parse(source).rootNode;
        assert.equal(root.hasError, false, source);
        const escapes = root.descendantsOfType("escape");
        assert.deepEqual(
          escapes.map((n) => n.text),
          expected,
          source,
        );
        for (const node of escapes)
          assert.equal(node.parent?.type, owner, source);
        if (expected.length)
          assert.equal(
            escapes[0].startIndex,
            start.length + slashes.length - 1,
            source,
          );
        const at = start.length + slashes.length + gap.length;
        assert.deepEqual(
          root.descendantsOfType("quote").map((n) => n.startIndex),
          expected.length ? [2, source.length - 2] : [2, at, source.length - 2],
          source,
        );
      }
    }
  }
});

test("value quotes and continuations are skipped before pairing dollars and checking for a nonempty reference", () => {
  const parser = createParser();
  for (const quote of ['"', "'"]) {
    for (const gap of [quote, `\\\n${quote}\\\r\n${quote}`]) {
      const reference = `$${gap}{pre${gap}fix}`;
      const empty = `\${${gap}}`;
      const escaped = `$${gap}\${x}`;
      const source = `v=${quote}${empty} ${escaped} ${reference}${quote}`;
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, source);
      assert.equal(root.descendantsOfType("syntax_issue").length, 0, source);
      for (const [type, expected] of Object.entries({
        variable_reference: [reference],
        variable_name: ["pre", "fix"],
        escape: ["$", "$"],
      })) {
        assert.deepEqual(
          root.descendantsOfType(type).map((node) => node.text),
          expected,
          source,
        );
      }
    }
  }
});

test("a quote inside a reference name stays in the name and affects only flag lists", () => {
  const parser = createParser();
  for (const [prefix, missing] of [
    ["v=", false],
    ["v=a", false],
    ["v='", false],
    ["Name: ", false],
    ["Requires: ", false],
    ["Link.ABI: ", false],
    ["Cflags: ", true],
  ]) {
    const source = `${prefix}\${x"y}`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("variable_name").map((node) => node.text),
      ['x"y'],
      source,
    );
    assert.deepEqual(
      root.descendantsOfType("missing_quote").map((n) => n.startIndex),
      missing ? [source.length] : [],
      source,
    );
  }
});

test("only nonempty closed references survive dollar escaping", () => {
  const parser = createParser();
  for (const prefix of ["v=", "Description: ", "Link.ABI: "]) {
    const source = `${prefix}\${} $\${a} $$\${b} \${c d} \${e`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false);
    assert.deepEqual(
      root.descendantsOfType("variable_reference").map((node) => node.text),
      [`\${b}`, `\${c d}`],
    );
  }
});

test("removing a version before a comment keeps the key and following property", () => {
  const source = "Requires: first, foo >= 1# end\nName: demo";
  const at = source.indexOf("1");
  const parser = createParser();
  const broken = edit(parser, parser.parse(source), at, "1", "");
  const root = broken.rootNode;
  assert.equal(root.hasError, false);
  assert.deepEqual(
    root.descendantsOfType("package_key").map((n) => n.text),
    ["first", "foo"],
  );
  const missing = root.descendantsOfType("missing_version");
  assert.deepEqual(
    missing.map((n) => [n.startIndex, n.endIndex]),
    [[at, at]],
  );
  assert.equal(root.lastNamedChild?.text, "Name: demo");
  const repaired = edit(parser, broken, at, "", "2").rootNode;
  assert.equal(repaired.descendantsOfType("syntax_issue").length, 0);
  assert.equal(repaired.descendantsOfType("package_version")[0].text, "2");
});

test("all dependency properties recognize comparisons across line continuations", () => {
  const parser = createParser();
  for (const key of [
    "Requires",
    "Requires.private",
    "Requires.internal",
    "Requires.shared",
    "Provides",
    "Conflicts",
    "Requ\\\nires",
  ]) {
    const source = `${key}: x \\\n  >\\\n=1, y`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("package_key").map((n) => n.text),
      ["x", "y"],
    );
    assert.deepEqual(
      root.descendantsOfType("operator_text").map((n) => n.text),
      [">", "="],
    );
    assert.equal(root.descendantsOfType("package_version")[0].text, "1");
  }
});

test("removing a fragment quote regroups the remaining arguments only on its own line", () => {
  const parser = createParser();
  for (const key of [
    "Cflags",
    "Cflags.private",
    "Cflags.shared",
    "Libs",
    "Libs.private",
    "Libs.shared",
  ]) {
    const source = `${key}: "a b" -x\nName: demo`;
    const at = source.lastIndexOf('"');
    const broken = edit(parser, parser.parse(source), at, '"', "");
    const root = broken.rootNode;
    assert.equal(root.hasError, false);
    assert.equal(root.descendantsOfType("fragment").length, 1);
    assert.equal(root.lastNamedChild?.text, "Name: demo");
    assert.equal(
      root.descendantsOfType("missing_quote")[0].startIndex,
      source.indexOf("\n") - 1,
    );
    const repaired = edit(parser, broken, at, "", '"').rootNode;
    assert.deepEqual(
      repaired.descendantsOfType("fragment").map((n) => n.text),
      ['"a b"', "-x"],
    );
    assert.equal(repaired.descendantsOfType("syntax_issue").length, 0);
  }
});

test("removing and restoring a continuation moves the next line between properties and fragments", () => {
  const parser = createParser();
  const input = "Libs: -la \\\nName: demo";
  const start = input.indexOf("\\");
  const split = edit(parser, parser.parse(input), start, "\\", "");
  assert.equal(split.rootNode.descendantsOfType("property").length, 2);
  const joined = edit(parser, split, start, "", "\\").rootNode;
  assert.equal(joined.namedChildCount, 1);
  assert.deepEqual(
    joined.descendantsOfType("fragment").map((n) => n.text),
    ["-la", "Name:", "demo"],
  );
});

test("only an unpaired backslash at EOF falls outside the value", () => {
  const parser = createParser();
  for (const [prefix, value] of [
    ["v=", ""],
    ["v=", "a"],
    ["v=", '"a'],
    ["Name: ", "x"],
    ["Cflags: ", "a"],
    ["Requires: ", "foo"],
    ["Requires: ", "foo >= 1"],
    ["Link.ABI: ", "c"],
  ]) {
    for (const [count, kept] of [
      [1, 0],
      [2, 2],
      [3, 2],
      [4, 4],
    ]) {
      const source = prefix + value + "\\".repeat(count);
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, source);
      assert.equal(root.descendantsOfType("syntax_issue").length, 0, source);
      const field = root.firstNamedChild?.childForFieldName("value");
      const expected = value + "\\".repeat(kept);
      assert.equal(field?.text, expected || undefined, source);
      assert.deepEqual(
        root.descendantsOfType("ignored_suffix").map((n) => n.text),
        count === kept ? [] : ["\\"],
        source,
      );
    }
  }
});

test("missing versions and closing quotes stay before the ignored backslash", () => {
  const parser = createParser();
  for (const [prefix, reason] of [
    ["Requires: foo >=", "missing_version"],
    ["Requires: foo >= \\\n ", "missing_version"],
    ['Cflags: "a', "missing_quote"],
    ["Libs: 'a", "missing_quote"],
    [`Libs.shared: \${x"} `, "missing_quote"],
  ]) {
    const source = `${prefix}\\`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.equal(root.lastNamedChild?.type, "ignored_suffix", source);
    assert.deepEqual(
      root
        .descendantsOfType(reason)
        .map((n) => [n.parent?.type, n.startIndex, n.endIndex]),
      [["incomplete_syntax", prefix.length, prefix.length]],
      source,
    );
  }
});

test("layout surrounding a value stays outside its field for every property type", () => {
  const parser = createParser();
  for (const prefix of ["v=", "Name:", "Link.ABI:", "Cflags:", "Requires:"]) {
    for (const [suffix, continuations] of [
      ["   #note", 0],
      [" \\\n", 1],
      [" \\\r\n \\\r  #note", 2],
      [" \\\n \t\n", 1],
      [" \\", 0],
      [" \\\n \t\\", 1],
    ]) {
      for (const value of ["foo", ""]) {
        const input = `${prefix}  \t${value}${suffix}`;
        const root = parser.parse(input).rootNode;
        assert.equal(root.hasError, false, input);
        const field = root.firstNamedChild?.childForFieldName("value");
        assert.equal(field?.text ?? null, value || null, input);
        assert.equal(
          root.descendantsOfType("line_continuation").length,
          continuations,
          input,
        );
      }
    }
  }
});

test("continuations preserve dollar pairs without joining whitespace-separated names", () => {
  const parser = createParser();
  for (const newline of ["\n", "\r", "\r\n"]) {
    const join = `\\${newline}`;
    const root = parser.parse(
      `v=$${join}\${x}${newline}Req ${join}uires: foo${newline}Requires ${join}: foo`,
    ).rootNode;
    assert.equal(root.hasError, false);
    assert.equal(root.descendantsOfType("variable_reference").length, 0);
    assert.deepEqual(
      root.descendantsOfType("escape").map((n) => n.text),
      ["$", "$"],
    );
    assert.equal(root.descendantsOfType("invalid_name_character").length, 1);
    assert.equal(root.descendantsOfType("dependency_list").length, 1);
  }
});

test("escaped whitespace requires more content on the logical line", () => {
  const parser = createParser();
  for (const [tail, outcome] of [
    ["", "incomplete_syntax"],
    ["\\", "incomplete_syntax"],
    ["#note", "invalid_syntax"],
    ["\nName: next", "invalid_syntax"],
    ["x", null],
    ["\\#", null],
  ]) {
    const source = `Cflags: a\\  \\\n \\\r\n\t${tail}`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    const issues = root.descendantsOfType("syntax_issue");
    assert.deepEqual(
      issues.map((issue) => [
        issue.firstNamedChild?.type,
        issue.firstNamedChild?.firstNamedChild?.type,
        issue.text,
      ]),
      outcome ? [[outcome, "dangling_escape", "\\ "]] : [],
      source,
    );
    assert.equal(
      root.descendantsOfType("escape").some((n) => n.text === "\\ "),
      !outcome,
      source,
    );
  }
});

test("each invalid name range stops at valid text, a continuation or trailing layout", () => {
  const parser = createParser();
  for (const [name, expected] of Object.entries({
    "foo! $\\j": ["! $\\"],
    "foo \\#!  \\\n": [" \\#!"],
    "foo! \\\n  ?bar@": ["! ", "  ?", "@"],
    "!_.x\\-  ": ["!", "\\-"],
    "foo!\\\\ \\\n!bar": ["!\\\\ ", "!"],
  })) {
    const source = `${name}=1`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("invalid_name_character").map((n) => n.text),
      expected,
      source,
    );
    assert.equal(
      root.firstNamedChild?.childForFieldName("value")?.text,
      "1",
      source,
    );
  }
});

test("a final backslash and its preceding layout leave only their part of a name incomplete", () => {
  const parser = createParser();
  const problems = (source) => {
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    return root
      .descendantsOfType("invalid_name_character")
      .map((n) => [n.parent?.type, n.text]);
  };
  for (const { name, invalid, incomplete } of [
    { name: "v\\", invalid: [], incomplete: ["\\"] },
    { name: "\\", invalid: [], incomplete: ["\\"] },
    { name: "foo- \\", invalid: ["-"], incomplete: [" \\"] },
    { name: "foo \\\n \\", invalid: [], incomplete: [" ", " \\"] },
    { name: "foo \\\n\\", invalid: [], incomplete: [" ", "\\"] },
    { name: "v\\\\\\", invalid: ["\\\\"], incomplete: ["\\"] },
    { name: "v\\\\", invalid: ["\\\\"], incomplete: [] },
    { name: "v \\ ", invalid: [" \\"], incomplete: [] },
    { name: "v\\\0", invalid: ["\\"], incomplete: [] },
  ]) {
    const damaged = invalid.map((text) => ["invalid_syntax", text]);
    assert.deepEqual(
      problems(name),
      [...damaged, ...incomplete.map((text) => ["incomplete_syntax", text])],
      name,
    );
    assert.deepEqual(problems(`${name}\n`), damaged, name);
  }
});

test("a fragment ends at whitespace inside braces unless quotes or an escape keep it in the reference", () => {
  const parser = createParser();
  for (const { value, fragments, references } of [
    { value: `a\${b c}d`, fragments: [`a\${b`, "c}d"], references: [] },
    {
      value: `\${b \\\n c} \${x}`,
      fragments: [`\${b`, "c}", `\${x}`],
      references: [`\${x}`],
    },
    { value: `"\${b" c}`, fragments: [`"\${b"`, "c}"], references: [] },
    {
      value: `\${b \${x}`,
      fragments: [`\${b`, `\${x}`],
      references: [`\${x}`],
    },
    {
      value: `"a\${b c}d"`,
      fragments: [`"a\${b c}d"`],
      references: [`\${b c}`],
    },
    {
      value: `'a\${b c}d'`,
      fragments: [`'a\${b c}d'`],
      references: [`\${b c}`],
    },
    {
      value: `a\${b\\ c}d`,
      fragments: [`a\${b\\ c}d`],
      references: [`\${b\\ c}`],
    },
    {
      value: `a\${"b c"}d`,
      fragments: [`a\${"b c"}d`],
      references: [`\${"b c"}`],
    },
    {
      value: `a\${x"} -b \${y"}c`,
      fragments: [`a\${x"}`, "-b", `\${y"}c`],
      references: [`\${x"}`, `\${y"}`],
    },
    {
      value: `\${x'} \\\n\${b c}\${y'}Z`,
      fragments: [`\${x'}`, `\${b c}\${y'}Z`],
      references: [`\${x'}`, `\${b c}`, `\${y'}`],
    },
    {
      value: `\${x"}\${b c}\${y"}\${d e}`,
      fragments: [`\${x"}\${b c}\${y"}\${d`, "e}"],
      references: [`\${x"}`, `\${b c}`, `\${y"}`],
    },
  ]) {
    const root = parser.parse(`Cflags: ${value}`).rootNode;
    assert.equal(root.hasError, false, value);
    assert.equal(root.descendantsOfType("syntax_issue").length, 0, value);
    for (const [type, expected] of Object.entries({
      fragment: fragments,
      variable_reference: references,
    })) {
      assert.deepEqual(
        root.descendantsOfType(type).map((n) => n.text),
        expected,
        value,
      );
    }
  }
});

test("only unescaped argument separators interrupt a quote spanning references", () => {
  const parser = createParser();
  for (const quote of ["'", '"']) {
    const part = `${quote}\${x${quote}}`;
    const first = `Libs.private: ${part}`;
    for (const [gap, split] of [
      ["", null],
      ["\\ ", null],
      ["\\\r\n", null],
      ["\t", first.length],
      [" \\\n ", first.length],
      ["\\\\ ", first.length + 2],
    ]) {
      const line = `${first}${gap}${part}`;
      const root = parser.parse(`${line}\nCflags: -Iok`).rootNode;
      assert.equal(root.hasError, false, line);
      assert.equal(root.lastNamedChild?.text, "Cflags: -Iok", line);
      assert.deepEqual(
        root
          .descendantsOfType("missing_quote")
          .map((n) => [n.parent?.type, n.startIndex, n.endIndex]),
        split === null
          ? []
          : [
              ["invalid_syntax", split, split],
              ["invalid_syntax", line.length, line.length],
            ],
        line,
      );
    }
  }
});

test("quotes in different references pair only within the same flag value", () => {
  const parser = createParser();
  const start = `Cflags.private: \${x"}`;
  for (const [gap, paired] of [
    ["", true],
    ["\\\r\n ", true],
    ["\\#", true],
    ['\\"', true],
    ["\0", false],
    ["#", false],
    ["\r\nName: ", false],
  ]) {
    const source = `${start}${gap}\${y"}\nLibs: -la`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.equal(root.lastNamedChild?.text, "Libs: -la", source);
    assert.deepEqual(
      root
        .descendantsOfType("missing_quote")
        .map((n) => [n.parent?.type, n.startIndex]),
      paired ? [] : [["invalid_syntax", start.length]],
      source,
    );
  }
});

test("an unclosed quoted fragment takes precedence over the flag list for the same missing quote", () => {
  const parser = createParser();
  for (const [value, owners] of [
    [`\${x\\"}`, []],
    [`\${x\\\\"}`, ["fragment_list"]],
    [`'\${x"}'`, []],
    [`"\${x"}"`, ["fragment_list"]],
    [`"\${x"}`, ["double_quoted"]],
    [`\${x"} 'a`, ["single_quoted"]],
  ]) {
    const source = `Libs: ${value}`;
    const root = parser.parse(source).rootNode;
    assert.equal(root.hasError, false, source);
    assert.deepEqual(
      root.descendantsOfType("syntax_issue").map((n) => n.parent?.type),
      owners,
      source,
    );
  }
});

test("a fragment escapes a literal dollar but preserves a reference or dollar pair", () => {
  const parser = createParser();
  for (const quote of ["", '"']) {
    for (const [tail, escapes] of Object.entries({
      "{}": ["\\$"],
      "{open": ["\\$"],
      "\\x": quote ? ["\\$"] : ["\\$", "\\x"],
      "\\\nx": ["\\$"],
      $: ["$$"],
      "\\\n$": ["$", "$"],
      "{var}": [],
      "\\\n{var}": [],
    })) {
      const value = `${quote}a\\$${tail}${quote}`;
      const source = `Cflags: ${value}   #note`;
      const root = parser.parse(source).rootNode;
      assert.equal(root.hasError, false, source);
      assert.equal(root.descendantsOfType("syntax_issue").length, 0, source);
      assert.deepEqual(
        root.descendantsOfType("escape").map((n) => n.text),
        escapes,
        source,
      );
      assert.deepEqual(
        root.descendantsOfType("variable_reference").map((n) => n.text),
        tail.endsWith("{var}") ? [`$${tail}`] : [],
        source,
      );
      assert.equal(
        root.firstNamedChild?.childForFieldName("value")?.text,
        value,
        source,
      );
    }
  }
});
