#include <string.h>
#include "tokens.h"
#include "tree_sitter/alloc.h"
#include "tree_sitter/parser.h"

static const enum Token no_token = TOKEN_COUNT;

enum Layout { UNCHECKED, TRAILING, INTERNAL, UNFINISHED };

typedef struct {
  char quote;
  bool escaped;
} Argument;

typedef struct {
  bool no_close;
  bool bad_name;
  enum Layout layout;
  Argument argument;
  char marker;
} Scanner;

static bool undecodable(int32_t c) {
  return c == -1 || (c >= 0xd800 && c <= 0xdfff);
}

static bool space(int32_t c) {
  return c == ' ' || c == '\t' || c == '\v' || c == '\f';
}

static bool newline(int32_t c) {
  return c == '\r' || c == '\n';
}

static bool item_end(int32_t c) {
  return c == 0 || c == '#' || newline(c);
}

static bool delimiter(int32_t c) {
  return c == '=' || c == ':';
}

static bool quote(int32_t c) {
  return c == '"' || c == '\'';
}

static bool operator_char(int32_t c) {
  return c == '<' || c == '>' || c == '!' || c == '=';
}

static bool alphanumeric(int32_t c) {
  return (c >= 'a' && c <= 'z') ||
    (c >= 'A' && c <= 'Z') ||
    (c >= '0' && c <= '9');
}

static bool name_char(int32_t c) {
  return alphanumeric(c) || c == '.' || c == '_';
}

static bool bad_name_char(int32_t c) {
  return !undecodable(c) &&
    c != '\\' &&
    !item_end(c) &&
    !space(c) &&
    !delimiter(c) &&
    !name_char(c);
}

static void advance(TSLexer *lexer) {
  lexer->advance(lexer, false);
}

static void end_token(TSLexer *lexer) {
  lexer->mark_end(lexer);
  if (lexer->lookahead > 0x7f) advance(lexer);
}

static bool split_pair(TSLexer *lexer) {
  const int32_t c = lexer->lookahead;
  advance(lexer);
  if (c < 0xd800 || c > 0xdbff) return false;
  if (lexer->lookahead < 0xdc00 || lexer->lookahead > 0xdfff) return false;
  advance(lexer);
  return true;
}

static void skip_spaces(TSLexer *lexer) {
  while (space(lexer->lookahead)) advance(lexer);
}

static void consume_newline(TSLexer *lexer) {
  const int32_t first = lexer->lookahead;
  advance(lexer);
  if (first == '\r' && lexer->lookahead == '\n') advance(lexer);
}

static bool continuation(TSLexer *lexer) {
  advance(lexer);
  if (!newline(lexer->lookahead)) return false;
  consume_newline(lexer);
  return true;
}

static int32_t skip_layout(TSLexer *lexer) {
  skip_spaces(lexer);
  while (lexer->lookahead == '\\') {
    if (!continuation(lexer)) return '\\';
    skip_spaces(lexer);
  }
  return lexer->lookahead;
}

static enum Layout
classify_layout(const TSLexer *lexer, int32_t next, enum Token kind) {
  if (item_end(next) || (kind == NAME_TEXT && delimiter(next))) return TRAILING;
  if (next == '\\' && lexer->eof(lexer))
    return kind == NAME_TEXT ? UNFINISHED : TRAILING;
  return INTERNAL;
}

static enum Token
missing(const TSLexer *lexer, enum Token invalid, enum Token incomplete) {
  return lexer->eof(lexer) ? incomplete : invalid;
}

static enum Token keyword(const char *name) {
  static const struct {
    const char *name;
    enum Token token;
  } keywords[] = {
    {"cflags", FRAGMENT_PREFIX},
    {"cflags.private", FRAGMENT_PREFIX},
    {"cflags.shared", FRAGMENT_PREFIX},
    {"libs", FRAGMENT_PREFIX},
    {"libs.private", FRAGMENT_PREFIX},
    {"libs.shared", FRAGMENT_PREFIX},
    {"requires", DEPENDENCY_PREFIX},
    {"requires.private", DEPENDENCY_PREFIX},
    {"requires.internal", DEPENDENCY_PREFIX},
    {"requires.shared", DEPENDENCY_PREFIX},
    {"provides", DEPENDENCY_PREFIX},
    {"conflicts", DEPENDENCY_PREFIX},
    {"link.abi", ABI_PREFIX},
  };
  for (size_t i = 0; i < sizeof keywords / sizeof *keywords; ++i)
    if (strcmp(name, keywords[i].name) == 0) return keywords[i].token;
  return FIRST_NAME;
}

enum { KEY_SIZE = sizeof("requires.internal") };

static size_t read_key(TSLexer *lexer, char *key, size_t size) {
  for (; name_char(lexer->lookahead); advance(lexer)) {
    const int32_t c = lexer->lookahead;
    if (size < KEY_SIZE)
      key[size++] = (char)(c >= 'A' && c <= 'Z' ? c + ('a' - 'A') : c);
  }
  return size;
}

static enum Token first_name(TSLexer *lexer) {
  char key[KEY_SIZE];
  size_t size = read_key(lexer, key, 0);
  lexer->mark_end(lexer);
  while (lexer->lookahead == '\\') {
    if (!continuation(lexer)) return FIRST_NAME;
    size = read_key(lexer, key, size);
  }
  if (size == KEY_SIZE || skip_layout(lexer) != ':') return FIRST_NAME;
  key[size] = '\0';
  return keyword(key);
}

static enum Token name(TSLexer *lexer, enum Token kind) {
  const int32_t first = lexer->lookahead;
  if (delimiter(first)) return INVALID_NAME;
  if (kind == FIRST_NAME && alphanumeric(first)) return first_name(lexer);
  const bool allowed = kind == NAME_TEXT && name_char(first);
  do {
    advance(lexer);
  } while (
    allowed ? name_char(lexer->lookahead) : bad_name_char(lexer->lookahead)
  );
  return allowed ? NAME_TEXT : BAD_NAME_START;
}

static bool name_kind(enum Token kind) {
  return kind == FIRST_NAME || kind == NAME_TEXT;
}

static bool fragment_kind(enum Token kind) {
  return kind == FRAGMENT_TEXT || kind == SINGLE_TEXT || kind == DOUBLE_TEXT;
}

static bool argument_space(Argument argument, int32_t c) {
  return !argument.quote && !argument.escaped && space(c);
}

static void argument_backslash(Argument *argument, int32_t next) {
  argument->escaped = argument->quote == '"'
    ? next == '"'
    : !argument->quote && (space(next) || quote(next));
}

static void advance_argument(Argument *argument, TSLexer *lexer) {
  const int32_t c = lexer->lookahead;
  if (!argument->escaped && quote(c)) {
    if (c == argument->quote) argument->quote = 0;
    else if (!argument->quote) argument->quote = (char)c;
  }
  argument->escaped = false;
  advance(lexer);
}

static bool reference_follows(
  Scanner *scanner,
  TSLexer *lexer,
  enum Token kind,
  int32_t marker
) {
  if (scanner->no_close || lexer->lookahead != '{') return false;
  advance(lexer);
  const bool fragment = fragment_kind(kind);
  Argument argument = scanner->argument;
  bool empty = true;
  for (;;) {
    const int32_t c = lexer->lookahead;
    if (c == '}') {
      if (fragment) scanner->argument = argument;
      return !empty;
    }
    if (item_end(c) || (fragment && argument_space(argument, c))) break;
    if (c == marker) {
      advance(lexer);
      continue;
    }
    if (c == '\\') {
      if (continuation(lexer)) continue;
      const int32_t next = lexer->lookahead;
      if (next == '#' || next == '\\') advance(lexer);
      else argument_backslash(&argument, next);
    } else advance_argument(&argument, lexer);
    empty = false;
  }
  scanner->no_close = true;
  return false;
}

static enum Token
dollar(Scanner *scanner, TSLexer *lexer, enum Token kind, int32_t marker) {
  advance(lexer);
  if (lexer->lookahead == '$') {
    advance(lexer);
    return ESCAPE;
  }
  lexer->mark_end(lexer);
  for (;;) {
    while (marker && lexer->lookahead == marker) advance(lexer);
    if (lexer->lookahead != '\\') break;
    if (!continuation(lexer)) return kind;
  }
  if (lexer->lookahead == '$') return SPLIT_DOLLAR;
  return reference_follows(scanner, lexer, kind, marker) ? REFERENCE_START
                                                         : kind;
}

static bool boundary(const TSLexer *lexer, enum Token kind) {
  const int32_t c = lexer->lookahead;
  return kind == SUFFIX_TEXT ? newline(c) || lexer->eof(lexer) : item_end(c);
}

static bool text_end(const TSLexer *lexer, enum Token kind, int32_t marker) {
  const int32_t c = lexer->lookahead;
  if (undecodable(c) || c == '\\' || boundary(lexer, kind)) return true;
  if (c == '$') return kind != SUFFIX_TEXT && kind != VARIABLE_NAME;
  switch (kind) {
    case SUFFIX_TEXT:
    case INITIAL_TEXT:
      return false;
    case VALUE_TEXT:
      return c == marker;
    case VARIABLE_NAME:
      return c == '}' || c == marker;
    default:
      return space(c) || c == ',';
  }
}

static enum Token text(TSLexer *lexer, enum Token kind, int32_t marker) {
  const bool value = kind == INITIAL_TEXT || kind == VALUE_TEXT;
  if (kind == FIRST_VERSION && lexer->lookahead == ',') advance(lexer);
  else if (text_end(lexer, kind, marker)) return no_token;
  while (!text_end(lexer, kind, marker)) {
    if (value && space(lexer->lookahead)) {
      lexer->mark_end(lexer);
      skip_spaces(lexer);
      if (item_end(lexer->lookahead) || lexer->lookahead == '\\') return kind;
    } else advance(lexer);
  }
  end_token(lexer);
  return kind;
}

static enum Token
fragment_text(Argument *argument, TSLexer *lexer, enum Token kind) {
  bool first = true;
  for (;;) {
    const int32_t c = lexer->lookahead;
    if (item_end(c) || undecodable(c) || c == '\\' || c == '$') break;
    if (kind == FRAGMENT_TEXT ? space(c) : argument_space(*argument, c)) {
      if (first) return INVALID_QUOTE;
      break;
    }
    const bool delimiter =
      (c == '\'' && kind != DOUBLE_TEXT) || (c == '"' && kind != SINGLE_TEXT);
    if (delimiter && !first) break;
    advance_argument(argument, lexer);
    if (delimiter) return c == '\'' ? SINGLE_QUOTE : DOUBLE_QUOTE;
    first = false;
  }
  end_token(lexer);
  return kind;
}

static enum Token
fragment_backslash(Scanner *scanner, TSLexer *lexer, enum Token kind) {
  const int32_t c = lexer->lookahead;
  if (c == '$')
    return dollar(scanner, lexer, kind, 0) == kind ? ESCAPE : no_token;
  if (kind == DOUBLE_TEXT && c != '"' && c != '\\' && c != '#' && c != '`')
    return kind;
  if (c == 0) return INVALID_ESCAPE;
  if (undecodable(c)) {
    if (!split_pair(lexer)) return kind;
    lexer->mark_end(lexer);
    return ESCAPE;
  }
  advance_argument(&scanner->argument, lexer);
  lexer->mark_end(lexer);
  if (space(c) && classify_layout(lexer, skip_layout(lexer), kind) == TRAILING)
    return missing(lexer, INVALID_ESCAPE, INCOMPLETE_ESCAPE);
  return ESCAPE;
}

static enum Token backslashes(TSLexer *lexer, enum Token kind, int32_t marker) {
  bool paired = false;
  do {
    if (!marker || !paired) lexer->mark_end(lexer);
    advance(lexer);
    paired = !paired;
  } while (lexer->lookahead == '\\');
  if (paired) {
    if (!marker || lexer->lookahead != marker) lexer->mark_end(lexer);
    return kind;
  }
  if (!marker) return kind;
  if (newline(lexer->lookahead)) {
    consume_newline(lexer);
    while (lexer->lookahead == '\\')
      if (!continuation(lexer)) return BACKSLASH_PAIR_PREFIX;
    if (lexer->lookahead == marker) return SPLIT_QUOTE_PREFIX;
  }
  return BACKSLASH_PAIR_PREFIX;
}

static enum Token finish_value(
  Scanner *scanner,
  const TSLexer *lexer,
  const bool *valid,
  enum Token kind
) {
  if (kind == SINGLE_TEXT || kind == DOUBLE_TEXT || scanner->argument.quote) {
    scanner->argument = (Argument){0};
    return missing(lexer, INVALID_QUOTE, INCOMPLETE_QUOTE);
  }
  if (valid[INVALID_VERSION])
    return missing(lexer, INVALID_VERSION, INCOMPLETE_VERSION);
  return no_token;
}

static enum Token backslash(
  Scanner *scanner,
  TSLexer *lexer,
  const bool *valid,
  enum Token kind,
  int32_t marker
) {
  lexer->mark_end(lexer);
  if (continuation(lexer)) {
    if (valid[TEXT_BREAK] && scanner->layout != TRAILING) return TEXT_BREAK;
    lexer->mark_end(lexer);
    const int32_t next = lexer->lookahead;
    if (!space(next) && (next != '\\' || !continuation(lexer)))
      scanner->layout = UNCHECKED;
    return LINE_CONTINUATION;
  }
  if (lexer->eof(lexer)) {
    const enum Token issue = finish_value(scanner, lexer, valid, kind);
    if (issue != no_token) return issue;
    lexer->mark_end(lexer);
    if (name_kind(kind)) return INCOMPLETE_BAD_NAME;
    return kind == SUFFIX_TEXT ? kind : IGNORED_START;
  }
  lexer->mark_end(lexer);
  if (fragment_kind(kind)) {
    argument_backslash(&scanner->argument, lexer->lookahead);
    if (kind != SINGLE_TEXT) return fragment_backslash(scanner, lexer, kind);
  }
  if (name_kind(kind)) kind = BAD_NAME_START;
  const int32_t c = lexer->lookahead;
  if (c == '\\') return backslashes(lexer, kind, marker);
  if (c == '#' || (marker && c == marker)) {
    advance(lexer);
    lexer->mark_end(lexer);
    if (valid[ESCAPE]) return ESCAPE;
  }
  return kind;
}

static enum Token whitespace(
  Scanner *scanner,
  TSLexer *lexer,
  const bool *valid,
  enum Token kind
) {
  skip_spaces(lexer);
  if (valid[VERSION_SPACE]) return VERSION_SPACE;
  lexer->mark_end(lexer);
  int32_t next = lexer->lookahead;
  const bool continued = next == '\\' && continuation(lexer);
  enum Layout layout = scanner->layout;
  if (layout == UNCHECKED) {
    if (continued) next = skip_layout(lexer);
    layout = classify_layout(lexer, next, kind);
  }
  scanner->layout = continued ? layout : UNCHECKED;
  if (layout == TRAILING) return PADDING;
  if (kind == NAME_TEXT) {
    if (layout == INTERNAL) return BAD_NAME_START;
    if (!continued) lexer->mark_end(lexer);
    return INCOMPLETE_BAD_NAME;
  }
  if (valid[COMPARISON_SPACE] && operator_char(next)) return COMPARISON_SPACE;
  if (valid[LIST_SPACE]) return LIST_SPACE;
  if (valid[FRAGMENT_SPACE]) {
    if (!scanner->argument.quote) scanner->no_close = false;
    return FRAGMENT_SPACE;
  }
  return kind == VALUE_TEXT ? VALUE_TEXT : PADDING;
}

static enum Token
end_item(Scanner *scanner, TSLexer *lexer, const bool *valid, enum Token kind) {
  const enum Token issue = finish_value(scanner, lexer, valid, kind);
  if (issue != no_token) return issue;
  if (valid[INVALID_SEPARATOR])
    return missing(lexer, INVALID_SEPARATOR, INCOMPLETE_SEPARATOR);
  if (newline(lexer->lookahead)) {
    consume_newline(lexer);
    *scanner = (Scanner){0};
    return NEWLINE;
  }
  if (lexer->lookahead != 0 || lexer->eof(lexer)) return no_token;
  text(lexer, SUFFIX_TEXT, 0);
  return IGNORED_START;
}

static enum Token text_kind(const bool *valid) {
  if (valid[INVALID_ESCAPE]) return FRAGMENT_TEXT;
  if (valid[SINGLE_QUOTE]) return SINGLE_TEXT;
  if (valid[DOUBLE_QUOTE]) return DOUBLE_TEXT;
  static const enum Token kinds[] = {
    FIRST_NAME,
    NAME_TEXT,
    INITIAL_TEXT,
    VALUE_TEXT,
    VARIABLE_NAME,
    KEY_TEXT,
    FIRST_VERSION,
    VERSION_TEXT,
    TAG_TEXT,
    SUFFIX_TEXT,
  };
  for (size_t i = 0; i < sizeof kinds / sizeof *kinds; ++i)
    if (valid[kinds[i]]) return kinds[i];
  return no_token;
}

static enum Token invalid_encoding(TSLexer *lexer) {
  while (undecodable(lexer->lookahead)) {
    lexer->mark_end(lexer);
    if (split_pair(lexer)) return INVALID_ENCODING;
  }
  end_token(lexer);
  return INVALID_ENCODING;
}

static enum Token operator_text(TSLexer *lexer) {
  do {
    advance(lexer);
  } while (operator_char(lexer->lookahead));
  return OPERATOR_TEXT;
}

static enum Token scan(Scanner *scanner, TSLexer *lexer, const bool *valid) {
  const int32_t c = lexer->lookahead;
  const enum Token kind = text_kind(valid);
  if (undecodable(c)) {
    if (!split_pair(lexer)) return invalid_encoding(lexer);
    end_token(lexer);
    return name_kind(kind) ? BAD_NAME_START : kind;
  }
  if (boundary(lexer, kind)) return end_item(scanner, lexer, valid, kind);
  if (kind == INITIAL_TEXT && valid[QUOTE] && quote(c))
    scanner->marker = (char)c;
  const int32_t marker = valid[QUOTE] ? scanner->marker : 0;
  if (c == '\\') return backslash(scanner, lexer, valid, kind, marker);
  if (valid[OPERATOR_TEXT] && operator_char(c)) return operator_text(lexer);
  const bool spaced = kind == VARIABLE_NAME ||
    kind == SINGLE_TEXT ||
    kind == DOUBLE_TEXT ||
    kind == SUFFIX_TEXT;
  if (space(c) && !spaced) return whitespace(scanner, lexer, valid, kind);
  if (name_kind(kind)) return name(lexer, kind);
  if (c == '$' && valid[REFERENCE_START])
    return dollar(scanner, lexer, kind, marker);
  if (fragment_kind(kind))
    return fragment_text(&scanner->argument, lexer, kind);
  if (marker && c == marker) {
    advance(lexer);
    return QUOTE;
  }
  return kind == no_token ? no_token : text(lexer, kind, marker);
}

void *tree_sitter_pkgconf_external_scanner_create(void) {
  return ts_calloc(1, sizeof(Scanner));
}

void tree_sitter_pkgconf_external_scanner_destroy(void *payload) {
  ts_free(payload);
}

unsigned
tree_sitter_pkgconf_external_scanner_serialize(void *payload, char *buffer) {
  const Scanner *scanner = payload;
  if (!scanner) return 0;
  buffer[0] = (char)(scanner->no_close |
    (scanner->bad_name << 1) |
    (scanner->layout << 2) |
    (scanner->argument.escaped << 4));
  buffer[1] = scanner->marker;
  buffer[2] = scanner->argument.quote;
  if (scanner->argument.quote) return 3;
  return scanner->marker ? 2 : buffer[0] != 0;
}

void tree_sitter_pkgconf_external_scanner_deserialize(
  void *payload,
  const char *buffer,
  unsigned length
) {
  Scanner *scanner = payload;
  if (!scanner) return;
  const unsigned char state = length ? (unsigned char)buffer[0] : 0;
  scanner->no_close = state & 1;
  scanner->bad_name = state & 2;
  scanner->layout = (state >> 2) & 3;
  scanner->argument.escaped = state & 16;
  scanner->marker = length > 1 ? buffer[1] : 0;
  scanner->argument.quote = length > 2 ? buffer[2] : 0;
}

bool tree_sitter_pkgconf_external_scanner_scan(
  void *payload,
  TSLexer *lexer,
  const bool *valid
) {
  if (valid[ERROR_SENTINEL]) return false;
  Scanner fallback = {0};
  Scanner *scanner = payload ? payload : &fallback;
  const enum Token token = scan(scanner, lexer, valid);
  if (token == no_token || !valid[token]) return false;
  const bool bad_name = token == BAD_NAME_START;
  lexer->result_symbol = bad_name && scanner->bad_name ? BAD_NAME_PART : token;
  scanner->bad_name = bad_name;
  return true;
}
