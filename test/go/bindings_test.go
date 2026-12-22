package tree_sitter_pkgconf_test

import (
	"testing"

	grammar "github.com/konomanoasa/tree-sitter-pkgconf/bindings/go"
	sitter "github.com/tree-sitter/go-tree-sitter"
)

func TestParsesPkgconfNameField(t *testing.T) {
	source := []byte("Name: probe\n")
	language := sitter.NewLanguage(grammar.Language())
	parser := sitter.NewParser()
	defer parser.Close()
	if err := parser.SetLanguage(language); err != nil {
		t.Fatal(err)
	}
	tree := parser.Parse(source, nil)
	if tree == nil {
		t.Fatal("parser returned no tree")
	}
	defer tree.Close()
	root := tree.RootNode()
	if root.Kind() != "document" || root.HasError() || root.Utf8Text(source) != string(source) {
		t.Fatalf("expected a complete document, got %s", root.ToSexp())
	}
}
