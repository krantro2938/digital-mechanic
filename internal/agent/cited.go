package agent

import (
	"bufio"
	"fmt"
	"os"
	"sync"
)

// CitedPages remembers which manual pages the agent has shown as sources. On a public stand
// (MANUAL_ACCESS=cited) only these pages can be viewed, so the manuals cannot be browsed or
// downloaded whole. The set is appended to a file so links in saved chats keep working.
type CitedPages struct {
	mu  sync.Mutex
	set map[string]bool
	out *os.File
}

func OpenCitedPages(path string) *CitedPages {
	c := &CitedPages{set: map[string]bool{}}
	if f, err := os.Open(path); err == nil {
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			c.set[sc.Text()] = true
		}
		f.Close()
	}
	c.out, _ = os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	return c
}

func citedKey(doc string, page int) string { return fmt.Sprintf("%s %d", doc, page) }

func (c *CitedPages) Add(doc string, page int) {
	if c == nil {
		return
	}
	k := citedKey(doc, page)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.set[k] {
		return
	}
	c.set[k] = true
	if c.out != nil {
		fmt.Fprintln(c.out, k)
	}
}

func (c *CitedPages) Has(doc string, page int) bool {
	if c == nil {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.set[citedKey(doc, page)]
}
