package rag

import (
	"reflect"
	"strings"
	"testing"
)

func TestNumbers(t *testing.T) {
	got := Numbers("моментом 421-461 Н*м, зазор 0,25-0,30 мм, 0.101 ... 0,345")
	want := []string{"421", "461", "0,25", "0,3", "0,101", "0,345"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Numbers = %v, want %v", got, want)
	}
}

func TestTokenizeStemsAndKeepsNumbers(t *testing.T) {
	a := Tokenize("Момент затяжки крышек коренных подшипников 421 Н·м")
	b := Tokenize("затяжка крышки коренного подшипника")
	common := 0
	set := map[string]bool{}
	for _, x := range a {
		set[x] = true
	}
	for _, x := range b {
		if set[x] {
			common++
		}
	}
	if common < 3 {
		t.Errorf("stemming should match inflections: %v vs %v", a, b)
	}
	if !set["421"] {
		t.Errorf("numbers must be kept: %v", a)
	}
}

func TestSearchDoc(t *testing.T) {
	idx := &Index{Manuals: map[string]Manual{}, chunks: []Chunk{
		{ID: "a:1:0", DocID: "a", Page: 1, Section: "Введение", Text: "Общие сведения о двигателе."},
		{ID: "a:3:0", DocID: "a", Page: 3, Section: "Клапаны", Text: "Тепловой зазор в клапанах 0,25-0,30 мм."},
		{ID: "a:3:1", DocID: "a", Page: 3, Section: "Клапаны", Text: "Зазор проверяют щупом."},
		{ID: "b:3:0", DocID: "b", Page: 3, Text: "Тепловой зазор другого двигателя."},
	}}
	hits := idx.SearchDoc("a", "ТЕПЛОВОЙ ЗАЗОР", 10)
	if len(hits) != 1 || hits[0].Page != 3 || hits[0].Section != "Клапаны" || !strings.Contains(hits[0].Snippet, "Тепловой зазор") {
		t.Fatalf("unexpected hits: %+v", hits)
	}
	if got := idx.SearchDoc("a", "зазор", 10); len(got) != 1 || got[0].Matches != 2 {
		t.Fatalf("want 2 matches on one page, got %+v", got)
	}
	if got := idx.SearchDoc("a", "", 10); got != nil {
		t.Fatal("empty query must return nil")
	}
}
