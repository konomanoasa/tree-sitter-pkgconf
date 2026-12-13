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

function issue($, token) {
  return field("issue", alias($[`_${token}_issue`], $.syntax_issue));
}

function namePart($, text) {
  return choice(
    text,
    issue($, "bad_name"),
    issue($, "incomplete_bad_name"),
    issue($, "invalid_encoding"),
  );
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
    issue($, "invalid_encoding"),
  );
}

function text($) {
  return seq(
    part($, alias($._initial_text, $.value_text)),
    repeat(part($, $.value_text)),
  );
}

function quoted($, text) {
  return choice(
    $.quote,
    seq(text($._backslash_pair_prefix), text("\\")),
    seq(
      text($._split_quote_prefix),
      alias("\\", $.escape),
      alias($.quote, $.escape),
    ),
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

function fragmentPart($, text) {
  return choice(part($, text), alias("\\", $.fragment_text));
}

function missingQuote($) {
  return choice(issue($, "invalid_quote"), issue($, "incomplete_quote"));
}

function quotedFragment($, delimiter, content) {
  return seq(delimiter, repeat(content), choice(delimiter, missingQuote($)));
}

function suffix($, start, text) {
  return seq(
    start,
    repeat(
      choice(
        alias($._suffix_text, text),
        $.line_continuation,
        issue($, "invalid_encoding"),
      ),
    ),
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
    $._first_name,
    $.name_text,
    $._fragment_prefix,
    $._dependency_prefix,
    $._abi_prefix,
    $.escape,
    $._split_dollar,
    $._reference_start,
    $.variable_name,
    $._initial_text,
    $.value_text,
    $.quote,
    $._backslash_pair_prefix,
    $._split_quote_prefix,
    $._fragment_space,
    $._single_quote,
    $._double_quote,
    $.fragment_text,
    $._single_text,
    $._double_text,
    $._list_space,
    $.key_text,
    $._comparison_space,
    $.operator_text,
    $._version_space,
    $._first_version,
    $.version_text,
    $.tag_text,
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
      suffix($, alias($._ignored_start, $.ignored_text), $.ignored_text),

    name: ($) =>
      seq(
        namePart($, alias($._first_name, $.name_text)),
        repeat(namePart($, $.name_text)),
      ),
    _bad_name: ($) => seq($._bad_name_start, repeat($._bad_name_part)),
    entry: ($) =>
      seq(
        field("name", $.name),
        choice(issue($, "invalid_separator"), issue($, "incomplete_separator")),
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
        optional(missingQuote($)),
      ),
    fragment: ($) =>
      repeat1(
        choice(
          fragmentPart($, $.fragment_text),
          $.single_quoted,
          $.double_quoted,
          issue($, "invalid_escape"),
          issue($, "incomplete_escape"),
        ),
      ),
    single_quoted: ($) =>
      quotedFragment(
        $,
        alias($._single_quote, "'"),
        part($, alias($._single_text, $.fragment_text)),
      ),
    double_quoted: ($) =>
      quotedFragment(
        $,
        alias($._double_quote, '"'),
        fragmentPart($, alias($._double_text, $.fragment_text)),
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
              issue($, "invalid_version"),
              issue($, "incomplete_version"),
            ),
          ),
        ),
      ),
    package_key: ($) => repeat1(part($, $.key_text)),
    version_operator: ($) => repeat1($.operator_text),
    package_version: ($) =>
      seq(
        part($, alias($._first_version, $.version_text)),
        repeat(part($, $.version_text)),
      ),
    _abi_name: ($) => keyword($, $._abi_prefix),
    abi_list: ($) => list($, $.abi_tag),
    abi_tag: ($) => repeat1(part($, $.tag_text)),
    variable_value: ($) =>
      choice(
        text($),
        seq(
          $.quote,
          repeat(
            choice(
              quoted($, (token) => alias(token, $.value_text)),
              part($, $.value_text, repeat($.quote)),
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
            quoted($, (token) => field("name", alias(token, $.variable_name))),
            issue($, "invalid_encoding"),
          ),
        ),
        "}",
      ),
    literal: ($) => text($),

    ...Object.fromEntries(
      problems.flatMap(([token, outcome, reason]) => [
        [`_${token}_outcome`, ($) => alias($[`_${token}`], $[reason])],
        [`_${token}_issue`, ($) => alias($[`_${token}_outcome`], $[outcome])],
      ]),
    ),
  },
});
