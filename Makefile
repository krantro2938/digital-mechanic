.PHONY: run build web materials index embed test eval docker clean-data

run:            ## start mocks + app (http://localhost:8000)
	./scripts/dev.sh

build: web      ## build the single binary bin/server (web app embedded)
	go build -o bin/server ./cmd/server

web:            ## build the frontend into web/dist
	cd web && bun install && bun run build

materials:      ## download manuals + mock data from MATERIALS_URL (.env) and build the index
	./scripts/fetch-materials.sh

index:          ## rebuild index/chunks.jsonl from the PDF manuals
	uv run --with pymupdf python -I indexer/build_index.py --manuals-dir materials/007_хакатон_ИИ --config config/manuals.json --out index/chunks.jsonl

embed:          ## optional: Gemini embeddings for semantic search (resumable, free-tier throttled)
	go run ./cmd/embed -batch 10 -pause 7s

test:           ## unit tests (Go) + mock contract tests
	go test ./...
	cd mocks/neurodvs && .venv/bin/python -m pytest -q

eval:           ## RAG / agent regression on eval/gold_questions.yaml (server must be running)
	uv run --with pyyaml python -I eval/run_eval.py

docker:         ## build and run everything with Docker Compose
	docker compose up --build

clean-data:     ## forget local tickets and page-image cache
	rm -rf data
