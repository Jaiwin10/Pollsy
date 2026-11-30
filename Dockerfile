# syntax=docker/dockerfile:1
# One image, one origin: Bun builds the React app, Go builds the API, and the
# Go server serves both. Same-origin means first-party cookies, no CORS, and
# WebSockets on the same host.

FROM oven/bun:1.4.4 AS web
WORKDIR /web
COPY frontend/package.json frontend/bun.lock ./
RUN bun install --frozen-lockfile
COPY frontend/ ./
RUN bun run build

FROM golang:1.26-alpine AS api
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/pollsy ./cmd/server

FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=api /out/pollsy /app/pollsy
COPY --from=web /web/dist /app/public
ENV APP_ENV=production STATIC_DIR=/app/public PORT=8080
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/app/pollsy"]
