#!/usr/bin/env bash
# Downloads the task materials (engine manual PDFs and the customer's mock data) from MATERIALS_URL
# and builds the search index. None of it is kept in Git: the manuals are the manufacturers'
# documents and the mock data belongs to the customer.
set -euo pipefail
cd "$(dirname "$0")/.."

env_value() { [ -f .env ] && grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -E 's/^["'\'']|["'\'']$//g' || true; }
URL="${MATERIALS_URL:-$(env_value MATERIALS_URL)}"
DEST="${MANUALS_DIR:-$(env_value MANUALS_DIR)}"; DEST="${DEST:-materials/007_хакатон_ИИ}"
[ -n "$URL" ] || { echo "Set MATERIALS_URL in .env (link to the task materials: a .zip or a public Yandex Disk folder)"; exit 1; }

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
case "$URL" in
  *disk.yandex.*|*yadi.sk*)
    api="https://cloud-api.yandex.net/v1/disk/public/resources/download?public_key=$(python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$URL")"
    href=$(curl -fsSL "$api" | python3 -c 'import json, sys; print(json.load(sys.stdin)["href"])')
    curl -fsSL "$href" -o "$tmp/materials.zip" ;;
  *) curl -fsSL "$URL" -o "$tmp/materials.zip" ;;
esac

mkdir -p "$tmp/x"
unzip -q -o "$tmp/materials.zip" -d "$tmp/x"
find "$tmp/x" -name 'neurodvs_hackathon_mock*.zip' -exec unzip -q -o {} -d "$tmp/x/mock" \;

mkdir -p "$DEST" mocks/neurodvs/data index
find "$tmp/x" -iname '*.pdf' -exec cp {} "$DEST/" \;
for f in vehicles.json fault_types.json; do
  src=$(find "$tmp/x" -name "$f" | head -1)
  [ -n "$src" ] && cp "$src" mocks/neurodvs/data/ || echo "warning: $f not found in the materials"
done
echo "Manuals: $(ls "$DEST"/*.pdf 2>/dev/null | wc -l) PDF in $DEST"

if command -v uv >/dev/null; then
  uv run -q --with pymupdf python -I indexer/build_index.py --manuals-dir "$DEST" --config config/manuals.json --out index/chunks.jsonl
else
  python3 -m pip install -q pymupdf && python3 -I indexer/build_index.py --manuals-dir "$DEST" --config config/manuals.json --out index/chunks.jsonl
fi
