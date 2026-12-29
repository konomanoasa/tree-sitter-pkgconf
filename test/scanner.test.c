#include "../src/tree_sitter/parser.h"
#include <assert.h>

typedef struct {
  TSLexer lexer;
  const char *input;
  size_t offset, end;
} MockLexer;

static void mock_advance(TSLexer *lexer, bool skip) {
  (void)skip;
  MockLexer *mock = (MockLexer *)lexer;
  assert(mock->input[mock->offset] != '\0');
  lexer->lookahead = mock->input[++mock->offset];
}

static void mock_mark_end(TSLexer *lexer) {
  MockLexer *mock = (MockLexer *)lexer;
  mock->end = mock->offset;
}

static bool mock_eof(const TSLexer *lexer) {
  return lexer->lookahead == '\0';
}

static MockLexer source(const char *input) {
  return (
    MockLexer
  ){.lexer =
      {.lookahead = input[0],
        .advance = mock_advance,
        .mark_end = mock_mark_end,
        .eof = mock_eof},
    .input = input};
}

#ifdef TREE_SITTER_REUSE_ALLOCATOR
#include <stdlib.h>
void *(*ts_current_calloc)(size_t, size_t) = calloc;
void (*ts_current_free)(void *) = free;
#endif

#include "../src/scanner.c"

static void continuation_consumes_only_the_crlf_pair(void) {
  MockLexer mock = source("\\\r\nx");
  bool valid[TOKEN_COUNT] = {[LINE_CONTINUATION] = true, [VALUE_TEXT] = true};
  valid[TEXT_BREAK] = true;
  assert(tree_sitter_pkgconf_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(
    mock.lexer.result_symbol == TEXT_BREAK && mock.end == 0 && mock.offset == 3
  );
  valid[TEXT_BREAK] = false;
  mock = source("\\\r\nx");
  assert(tree_sitter_pkgconf_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.lexer.result_symbol == LINE_CONTINUATION);
  assert(mock.offset == 3);
}

static void error_recovery_never_inserts_a_zero_width_token(void) {
  MockLexer mock = source("=");
  bool valid[TOKEN_COUNT];
  for (size_t i = 0; i < TOKEN_COUNT; ++i) valid[i] = true;
  assert(!tree_sitter_pkgconf_external_scanner_scan(NULL, &mock.lexer, valid));
  assert(mock.offset == 0);
}

static void failed_reference_lookahead_is_cached_only_until_newline(void) {
  void *scanner = tree_sitter_pkgconf_external_scanner_create();
  bool valid[TOKEN_COUNT] =
    {[REFERENCE_START] = true, [VALUE_TEXT] = true, [NEWLINE] = true};
  MockLexer first = source("${a${b\n");
  assert(
    tree_sitter_pkgconf_external_scanner_scan(scanner, &first.lexer, valid)
  );
  assert(first.end == 1 && first.offset == 6);
  char state[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  unsigned length =
    tree_sitter_pkgconf_external_scanner_serialize(scanner, state);
  assert(length == 1);
  tree_sitter_pkgconf_external_scanner_deserialize(scanner, NULL, 0);
  tree_sitter_pkgconf_external_scanner_deserialize(scanner, state, length);
  MockLexer second = source("${b\n");
  assert(
    tree_sitter_pkgconf_external_scanner_scan(scanner, &second.lexer, valid)
  );
  assert(second.offset == 1);
  MockLexer end = source("\nx");
  assert(tree_sitter_pkgconf_external_scanner_scan(scanner, &end.lexer, valid));
  assert(end.lexer.result_symbol == NEWLINE);
  assert(tree_sitter_pkgconf_external_scanner_serialize(scanner, state) == 0);
  tree_sitter_pkgconf_external_scanner_destroy(scanner);
}

static void reference_lookahead_stops_at_the_brace_and_keeps_quotes(void) {
  Scanner scanner = {0};
  bool valid[TOKEN_COUNT] =
    {[FRAGMENT_TEXT] = true, [INVALID_ESCAPE] = true, [REFERENCE_START] = true};
  MockLexer first = source("${x\"}${b c\"} tail\n");
  assert(
    tree_sitter_pkgconf_external_scanner_scan(&scanner, &first.lexer, valid)
  );
  assert(first.lexer.result_symbol == REFERENCE_START);
  assert(first.end == 1 && first.offset == 4);
  char state[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  unsigned length =
    tree_sitter_pkgconf_external_scanner_serialize(&scanner, state);
  tree_sitter_pkgconf_external_scanner_deserialize(&scanner, NULL, 0);
  tree_sitter_pkgconf_external_scanner_deserialize(&scanner, state, length);
  MockLexer second = source("${b c\"} tail\n");
  assert(
    tree_sitter_pkgconf_external_scanner_scan(&scanner, &second.lexer, valid)
  );
  assert(second.lexer.result_symbol == REFERENCE_START);
  assert(second.end == 1 && second.offset == 6);
  assert(tree_sitter_pkgconf_external_scanner_serialize(&scanner, state) == 0);
}

static void flags_keep_their_context_where_text_is_not_valid(void) {
  static const struct {
    const char *input;
    enum Token context, expected;
  } cases[] = {
    {"'", SINGLE_QUOTE, SINGLE_QUOTE},
    {"\"", DOUBLE_QUOTE, DOUBLE_QUOTE},
    {"", SINGLE_QUOTE, INCOMPLETE_QUOTE},
    {"\n", DOUBLE_QUOTE, INVALID_QUOTE},
    {" b", DOUBLE_QUOTE, INVALID_QUOTE},
    {"\\ ", INVALID_ESCAPE, INCOMPLETE_ESCAPE},
    {"\\ \n", INVALID_ESCAPE, INVALID_ESCAPE},
  };
  for (size_t i = 0; i < sizeof cases / sizeof *cases; ++i) {
    MockLexer mock = source(cases[i].input);
    bool valid[TOKEN_COUNT] = {
      [INVALID_ENCODING] = true,
      [INVALID_QUOTE] = true,
      [INCOMPLETE_QUOTE] = true,
    };
    valid[cases[i].context] = true;
    valid[cases[i].expected] = true;
    assert(tree_sitter_pkgconf_external_scanner_scan(NULL, &mock.lexer, valid));
    assert(mock.lexer.result_symbol == cases[i].expected);
  }
}

static void continued_whitespace_reuses_only_the_current_gap(void) {
  Scanner scanner = {0};
  bool valid[TOKEN_COUNT] =
    {[FRAGMENT_SPACE] = true, [PADDING] = true, [LINE_CONTINUATION] = true};
  MockLexer first = source(" \\\n \\\n \\\n#");
  assert(
    tree_sitter_pkgconf_external_scanner_scan(&scanner, &first.lexer, valid)
  );
  assert(
    first.lexer.result_symbol == PADDING && first.end == 1 && first.offset == 9
  );
  char state[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
  unsigned length =
    tree_sitter_pkgconf_external_scanner_serialize(&scanner, state);
  tree_sitter_pkgconf_external_scanner_deserialize(&scanner, state, length);
  MockLexer second = source(" \\\n \\\n#");
  assert(
    tree_sitter_pkgconf_external_scanner_scan(&scanner, &second.lexer, valid)
  );
  assert(
    second.lexer.result_symbol == PADDING &&
    second.end == 1 &&
    second.offset == 3
  );
  static const char *const ends[] = {"\\\n#", "\\\n\\$$"};
  for (size_t i = 0; i < sizeof ends / sizeof *ends; ++i) {
    tree_sitter_pkgconf_external_scanner_deserialize(&scanner, state, length);
    MockLexer last = source(ends[i]);
    assert(
      tree_sitter_pkgconf_external_scanner_scan(&scanner, &last.lexer, valid)
    );
    assert(last.lexer.result_symbol == LINE_CONTINUATION && last.end == 2);
    char cleared[TREE_SITTER_SERIALIZATION_BUFFER_SIZE];
    assert(
      tree_sitter_pkgconf_external_scanner_serialize(&scanner, cleared) == 0
    );
  }
}

int main(void) {
  flags_keep_their_context_where_text_is_not_valid();
  continued_whitespace_reuses_only_the_current_gap();
  reference_lookahead_stops_at_the_brace_and_keeps_quotes();
  failed_reference_lookahead_is_cached_only_until_newline();
  continuation_consumes_only_the_crlf_pair();
  error_recovery_never_inserts_a_zero_width_token();
  return 0;
}
