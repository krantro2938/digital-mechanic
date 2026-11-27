package rag

import (
	"regexp"
	"strings"
	"unicode"

	"github.com/kljensen/snowball/russian"
)

var stopwords = map[string]bool{}

func init() {
	for _, w := range strings.Fields(`и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между это ли какие каков какова каковы какое сколько нужно ли`) {
		stopwords[w] = true
	}
}

// Tokenize lowercases, folds ё→е, splits on non-alphanumerics, drops stopwords
// and stems Russian words. Numbers are kept as tokens ("421", "0,25" → "0,25").
func Tokenize(s string) []string {
	s = strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(s, "ё", "е"), "Ё", "Е"))
	var out []string
	var cur []rune
	flush := func() {
		if len(cur) == 0 {
			return
		}
		w := strings.Trim(string(cur), ",.")
		cur = cur[:0]
		if w == "" || stopwords[w] {
			return
		}
		if isNumeric(w) {
			out = append(out, strings.ReplaceAll(w, ".", ","))
			return
		}
		if len([]rune(w)) < 2 {
			return
		}
		if hasCyrillic(w) {
			w = russian.Stem(w, false)
		}
		out = append(out, w)
	}
	runes := []rune(s)
	for i, r := range runes {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			cur = append(cur, r)
		case (r == ',' || r == '.') && len(cur) > 0 && unicode.IsDigit(cur[len(cur)-1]) && i+1 < len(runes) && unicode.IsDigit(runes[i+1]):
			cur = append(cur, r) // decimal separator inside a number
		default:
			flush()
		}
	}
	flush()
	return out
}

func isNumeric(w string) bool {
	for _, r := range w {
		if !unicode.IsDigit(r) && r != ',' && r != '.' {
			return false
		}
	}
	return true
}

func hasCyrillic(w string) bool {
	for _, r := range w {
		if unicode.Is(unicode.Cyrillic, r) {
			return true
		}
	}
	return false
}

var numberRe = regexp.MustCompile(`\d+(?:[.,]\d+)?`)

// Numbers extracts numeric literals normalised to use a comma decimal separator.
func Numbers(s string) []string {
	var out []string
	for _, m := range numberRe.FindAllString(s, -1) {
		out = append(out, NormalizeNumber(m))
	}
	return out
}

func NormalizeNumber(n string) string {
	n = strings.ReplaceAll(n, ".", ",")
	if strings.Contains(n, ",") {
		n = strings.TrimRight(strings.TrimRight(n, "0"), ",")
	}
	n = strings.TrimLeft(n, "0")
	if n == "" || strings.HasPrefix(n, ",") {
		n = "0" + n
	}
	return n
}
