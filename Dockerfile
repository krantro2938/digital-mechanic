# --- frontend ---
FROM oven/bun:1-alpine AS web
WORKDIR /web
COPY web/package.json web/bun.lock* ./
RUN bun install --frozen-lockfile || bun install
COPY web/ ./
RUN bun run build

# --- backend (web app embedded) ---
FROM golang:1.24-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web /web/dist ./web/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/server ./cmd/server

# --- runtime: poppler renders manual pages for the citation viewer ---
FROM alpine:3.20
RUN apk add --no-cache poppler-utils ca-certificates tzdata
WORKDIR /app
COPY --from=build /out/server /app/server
COPY config ./config
# index/ and mocks/neurodvs/data are mounted at run time (fetched by scripts/fetch-materials.sh)
ENV ADDR=:8000 DATA_DIR=/app/data
EXPOSE 8000
CMD ["/app/server"]
