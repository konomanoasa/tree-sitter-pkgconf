const problems = [
  ["invalid_encoding", "invalid_syntax", "invalid_encoding"],
  ["invalid_version", "invalid_syntax", "missing_version"],
  ["incomplete_version", "incomplete_syntax", "missing_version"],
  ["invalid_quote", "invalid_syntax", "missing_quote"],
  ["incomplete_quote", "incomplete_syntax", "missing_quote"],
  ["invalid_escape", "invalid_syntax", "dangling_escape"],
  ["incomplete_escape", "incomplete_syntax", "dangling_escape"],
  ["bad_name", "invalid_syntax", "invalid_name_character"],
  ["incomplete_bad_name", "incomplete_syntax", "invalid_name_character"],
  ["invalid_name", "invalid_syntax", "missing_name"],
  ["invalid_separator", "invalid_syntax", "missing_separator"],
  ["incomplete_separator", "incomplete_syntax", "missing_separator"],
];

function issue($, ...tokens) {
  const issues = tokens.map((token) =>
    alias($[`_${token}_issue`], $.syntax_issue),
  );
  return field("issue", choice(...issues));
}

function name($) {
  return choice(field("name", $.name), issue($, "invalid_name"));
}

function part($, text, ...between) {
  return choice(
    text,
    $.escape,
    seq(alias($._split_dollar, $.escape), ...between, alias("$", $.escape)),
    $.variable_reference,
  );
}

function rest($, node, problem = issue($, "invalid_encoding")) {
  const nodes = repeat(node);
  return seq(nodes, repeat(seq(problem, nodes)));
}

function parts($, node, problem = issue($, "invalid_encoding"), first = node) {
  return seq(choice(first, problem), rest($, node, problem));
}

function textRun($, unit, first) {
  const run = first ? seq(first, repeat(unit)) : repeat1(unit);
  return prec.right(seq(run, optional($._text_break)));
}

function text($) {
  return parts(
    $,
    part($, $.value_text),
    issue($, "invalid_encoding"),
    part($, alias($.initial_text, $.value_text)),
  );
}

function quoted($, prefix) {
  return choice(
    $.quote,
    seq(prefix, alias("\\", $.escape), alias($.quote, $.escape)),
  );
}

function list($, element) {
  const separator = choice(",", $._list_space);
  const separators = repeat1(separator);
  const leading = seq(",", repeat(separator));
  return choice(
    leading,
    seq(
      optional(leading),
      element,
      repeat(seq(separators, element)),
      optional(separators),
    ),
  );
}

function quotedFragment($, delimiter, content) {
  return seq(
    delimiter,
    rest($, content),
    choice(delimiter, issue($, "invalid_quote", "incomplete_quote")),
  );
}

function suffix($, start, text) {
  return seq(
    start,
    repeat(choice(text, $.line_continuation, issue($, "invalid_encoding"))),
  );
}

function keyword($, prefix) {
  return seq(alias(prefix, $.name_text), repeat($.name_text));
}

function item(key, separator, value) {
  return seq(key, separator, optional(field("value", value)));
}

function listProperty($, key, value) {
  return item(field("name", alias(key, $.name)), ":", value);
}

export default grammar({
  name: "pkgconf",
  extras: ($) => [$._padding, $.line_continuation],
  externals: ($) => [
    $._newline,
    $._padding,
    $.line_continuation,
    $._ignored_start,
    $._suffix_text,
    $._text_break,
    $._first_name,
    $.name_text,
    $._fragment_prefix,
    $._dependency_prefix,
    $._abi_prefix,
    $.escape,
    $._split_dollar,
    $._reference_start,
    $._variable_name,
    $._initial_text,
    $._value_text,
    $.quote,
    $._backslash_pair_prefix,
    $._split_quote_prefix,
    $._fragment_space,
    $._single_quote,
    $._double_quote,
    $._fragment_text,
    $._single_text,
    $._double_text,
    $._list_space,
    $._key_text,
    $._comparison_space,
    $.operator_text,
    $._version_space,
    $._first_version,
    $._version_text,
    $._tag_text,
    ...problems.flatMap(([token]) =>
      token === "bad_name"
        ? [$._bad_name_start, $._bad_name_part]
        : [$[`_${token}`]],
    ),
    $._error_sentinel,
  ],
  rules: {
    document: ($) =>
      seq(repeat(seq(optional($._line), $._newline)), optional($._line)),
    _line: ($) =>
      choice(
        $._suffix,
        seq(
          choice($.variable_definition, $.property, $.entry),
          optional($._suffix),
        ),
      ),
    _suffix: ($) => choice($.comment, $.ignored_suffix),
    comment: ($) => suffix($, $.comment_marker, $.comment_text),
    comment_marker: () => "#",
    ignored_suffix: ($) =>
      suffix($, alias($.ignored_head, $.ignored_text), $.ignored_text),

    name: ($) => {
      const problem = issue(
        $,
        "bad_name",
        "incomplete_bad_name",
        "invalid_encoding",
      );
      return seq(
        choice(alias($._first_name, $.name_text), problem),
        repeat(choice($.name_text, problem)),
      );
    },
    _bad_name: ($) => seq($._bad_name_start, repeat($._bad_name_part)),
    entry: ($) =>
      seq(
        field("name", $.name),
        issue($, "invalid_separator", "incomplete_separator"),
      ),
    variable_definition: ($) => item(name($), "=", $.variable_value),
    property: ($) =>
      choice(
        item(name($), ":", $.literal),
        listProperty($, $._fragment_name, $.fragment_list),
        listProperty($, $._dependency_name, $.dependency_list),
        listProperty($, $._abi_name, $.abi_list),
      ),
    _fragment_name: ($) => keyword($, $._fragment_prefix),
    fragment_list: ($) =>
      seq(
        $.fragment,
        repeat(seq(repeat1($._fragment_space), $.fragment)),
        optional(issue($, "invalid_quote", "incomplete_quote")),
      ),
    fragment: ($) =>
      parts(
        $,
        choice(part($, $.fragment_text), $.single_quoted, $.double_quoted),
        issue($, "invalid_encoding", "invalid_escape", "incomplete_escape"),
      ),
    single_quoted: ($) =>
      quotedFragment(
        $,
        alias($._single_quote, "'"),
        part($, alias($.single_text, $.fragment_text)),
      ),
    double_quoted: ($) =>
      quotedFragment(
        $,
        alias($._double_quote, '"'),
        part($, alias($.double_text, $.fragment_text)),
      ),
    _dependency_name: ($) => keyword($, $._dependency_prefix),
    dependency_list: ($) => list($, $.package_spec),
    package_spec: ($) =>
      seq(
        field("key", $.package_key),
        optional(
          seq(
            $._comparison_space,
            field("operator", $.version_operator),
            repeat($._version_space),
            choice(
              field("version", $.package_version),
              issue($, "invalid_version", "incomplete_version"),
            ),
          ),
        ),
      ),
    package_key: ($) => parts($, part($, $.key_text)),
    version_operator: ($) => repeat1($.operator_text),
    package_version: ($) =>
      parts(
        $,
        part($, $.version_text),
        issue($, "invalid_encoding"),
        part($, alias($.first_version, $.version_text)),
      ),
    _abi_name: ($) => keyword($, $._abi_prefix),
    abi_list: ($) => list($, $.abi_tag),
    abi_tag: ($) => parts($, part($, $.tag_text)),
    variable_value: ($) =>
      choice(
        text($),
        seq(
          $.quote,
          rest(
            $,
            choice(
              quoted($, alias($.split_value, $.value_text)),
              part($, alias($.quoted_text, $.value_text), repeat($.quote)),
            ),
          ),
        ),
      ),
    variable_reference: ($) =>
      seq(
        alias($._reference_start, "$"),
        repeat($.quote),
        "{",
        repeat1(
          choice(
            field("name", $.variable_name),
            $.escape,
            quoted($, field("name", alias($.split_name, $.variable_name))),
            issue($, "invalid_encoding"),
          ),
        ),
        "}",
      ),
    literal: ($) => text($),
    initial_text: ($) => textRun($, $._value_text, $._initial_text),
    value_text: ($) => textRun($, $._value_text),
    _literal_backslash: () => /\\/,
    _backslash_pair: ($) => seq($._backslash_pair_prefix, $._literal_backslash),
    _quoted_piece: ($) => choice($._value_text, $._backslash_pair),
    _name_piece: ($) => choice($._variable_name, $._backslash_pair),
    quoted_text: ($) => textRun($, $._quoted_piece),
    variable_name: ($) => textRun($, $._name_piece),
    split_value: ($) => seq(repeat($._quoted_piece), $._split_quote_prefix),
    split_name: ($) => seq(repeat($._name_piece), $._split_quote_prefix),
    fragment_text: ($) =>
      textRun($, choice($._fragment_text, $._literal_backslash)),
    single_text: ($) => textRun($, $._single_text),
    double_text: ($) =>
      textRun($, choice($._double_text, $._literal_backslash)),
    key_text: ($) => textRun($, $._key_text),
    first_version: ($) => textRun($, $._version_text, $._first_version),
    version_text: ($) => textRun($, $._version_text),
    tag_text: ($) => textRun($, $._tag_text),
    comment_text: ($) => textRun($, $._suffix_text),
    ignored_head: ($) => textRun($, $._suffix_text, $._ignored_start),
    ignored_text: ($) => textRun($, $._suffix_text),

    ...Object.fromEntries(
      problems.flatMap(([token, outcome, reason]) => [
        [`_${token}_outcome`, ($) => alias($[`_${token}`], $[reason])],
        [`_${token}_issue`, ($) => alias($[`_${token}_outcome`], $[outcome])],
      ]),
    ),
  },
});
