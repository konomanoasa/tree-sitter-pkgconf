[
  (comment_marker)
  (comment_text)
] @comment

(line_continuation) @punctuation.special

[
  (value_text)
  (fragment_text)
  (version_text)
] @string

(escape) @string.escape

[
  (quote)
  "'"
  "\""
  ":"
  ","
] @punctuation.delimiter

[
  "="
  (operator_text)
] @operator

[
  "$"
  "{"
  "}"
] @punctuation.special

(variable_name) @variable

(key_text) @module

(tag_text) @constant

(variable_definition
  name: (name
    (name_text) @variable))

(property
  name: (name
    (name_text) @property))
