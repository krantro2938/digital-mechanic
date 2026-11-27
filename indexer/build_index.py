"""Build the manual chunk index used by the Go server.

Usage:
    uv run --with pymupdf python -I indexer/build_index.py \
        --manuals-dir materials/007_хакатон_ИИ --config config/manuals.json --out index/chunks.jsonl

Each output line: {"id", "doc_id", "page", "section", "text"} where page is the 1-based PDF page index.
Chunks never cross page boundaries, so every citation points to exactly one PDF page.
"""
import argparse
import collections
import json
import os
import re

import pymupdf

TARGET = 900        # soft chunk size, characters
MIN_CHUNK = 120     # chunks shorter than this are merged into a neighbour on the same page
REPEAT_SHARE = 0.25 # a line that appears on more than this share of pages is a running header/footer

BOILERPLATE = [
    r"^Требуемые условия$", r"^Таблица \d+ Требуемые условия$", r"^Наименование\s+Модуль данных$",
    r"^Нет условий$", r"^Действительно: ?Все.*$", r"^Конец модуля данных$", r"^\d{4}-\d{2}-\d{2}\s+Страница \d+$",
    r"^Требования после завершения работы$", r"^Страница \d+$", r"^\d{1,3}$",
]
BOILER_RE = [re.compile(p) for p in BOILERPLATE]


def norm_line(s):
    return re.sub(r"\d+", "#", re.sub(r"\s+", " ", s.strip().lower()))


def clean_block(text):
    text = text.replace("­", "")
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)          # de-hyphenate across line breaks
    lines = [l.strip() for l in text.split("\n")]
    return lines


NUMBERED_HEADING = re.compile(r"^\d+(\.\d+){0,3}\.?\s+[А-ЯЁ][^.;:]{3,80}$")


def is_heading(line):
    letters = [c for c in line if c.isalpha()]
    if len(letters) < 6 or len(line) > 90:
        return False
    if NUMBERED_HEADING.match(line):
        return True
    upper = sum(1 for c in letters if c.isupper())
    return upper / len(letters) > 0.75


def toc_sections(doc):
    """Map page -> deepest TOC title that starts on or before it."""
    # Some PDFs carry page-number bookmarks only ("Страница 41", "Page 35"): useless as section titles.
    toc = [e for e in doc.get_toc() if not re.match(r"^\s*(страница|page|стр\.?)\s*\d+\s*$", e[1], re.I)
           and sum(c.isalpha() for c in e[1]) >= 4]
    if len(toc) < 10:
        return None
    by_page = {}
    current = ""
    entries = sorted(((p, i, t) for i, (lvl, t, p) in enumerate(toc) if p > 0), key=lambda x: (x[0], x[1]))
    j = 0
    for page in range(1, doc.page_count + 1):
        while j < len(entries) and entries[j][0] <= page:
            current = entries[j][2].strip()
            j += 1
        by_page[page] = current
    return by_page


def build(manual, manuals_dir):
    path = os.path.join(manuals_dir, manual["file"])
    doc = pymupdf.open(path)
    pages_lines = []
    for page in doc:
        lines = []
        for b in page.get_text("blocks"):
            if b[6] != 0:  # image block
                continue
            block_lines = [l for l in clean_block(b[4]) if l]
            if block_lines:
                lines.append(block_lines)
        pages_lines.append(lines)

    # Running headers / footers: lines repeated on many pages.
    counts = collections.Counter()
    for lines in pages_lines:
        seen = {norm_line(l) for block in lines for l in block}
        counts.update(seen)
    repeated = {k for k, v in counts.items() if v > REPEAT_SHARE * doc.page_count and len(k) > 3}

    toc = toc_sections(doc)
    heading = ""
    chunks = []
    for pno, blocks in enumerate(pages_lines, start=1):
        section = toc[pno] if toc else heading
        paras = []
        for block in blocks:
            kept = [l for l in block
                    if norm_line(l) not in repeated and not any(r.match(l) for r in BOILER_RE)]
            if not kept:
                continue
            joined = " ".join(kept)
            # A short title-like first line on a page also counts as a heading (536 РК data modules).
            first_title = not paras and len(joined) < 110 and joined[:1].isupper() and not joined.rstrip().endswith((".", ";", ","))
            is_caption = re.match(r"^(рис\.?|рисунок|таблица)\s*\d", joined, re.I)
            if not toc and not is_caption and (is_heading(joined) or first_title):
                heading = joined
                if not paras:
                    section = heading
            paras.append(" ".join(kept))
        if not paras:
            continue
        # Pack paragraphs into chunks of ~TARGET chars, never crossing the page.
        buf = []
        size = 0
        page_chunks = []
        for p in paras:
            if size + len(p) > TARGET and size >= MIN_CHUNK:
                page_chunks.append(buf)
                buf = [buf[-1]] if len(buf[-1]) < 250 else []  # small overlap
                size = sum(len(x) for x in buf)
            buf.append(p)
            size += len(p)
        if buf:
            if page_chunks and size < MIN_CHUNK:
                page_chunks[-1].extend(x for x in buf if x not in page_chunks[-1])
            else:
                page_chunks.append(buf)
        for k, parts in enumerate(page_chunks):
            text = re.sub(r"\s+", " ", " ".join(parts)).strip()
            if len(text) < 40:
                continue
            chunks.append({
                "id": f"{manual['doc_id']}:{pno}:{k}",
                "doc_id": manual["doc_id"],
                "page": pno,
                "section": section[:160],
                "text": text,
            })
    return chunks, doc.page_count


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--manuals-dir", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    with open(args.config, encoding="utf-8") as f:
        manuals = json.load(f)
    total = 0
    with open(args.out, "w", encoding="utf-8") as out:
        for m in manuals:
            chunks, n = build(m, args.manuals_dir)
            if n != m["pages"]:
                print(f"WARNING {m['doc_id']}: config says {m['pages']} pages, PDF has {n}")
            for c in chunks:
                out.write(json.dumps(c, ensure_ascii=False) + "\n")
            total += len(chunks)
            print(f"{m['doc_id']}: {n} pages -> {len(chunks)} chunks")
    print(f"total {total} chunks -> {args.out}")


if __name__ == "__main__":
    main()
