FROM golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS build

WORKDIR /src/backend
ENV GOMAXPROCS=4
ENV GOMODCACHE=/go/pkg/mod
ENV GOCACHE=/root/.cache/go-build
COPY go.mod go.sum ./
RUN --mount=type=cache,id=skills-modules-gomod,target=/go/pkg/mod go mod download
COPY . .
RUN --mount=type=cache,id=skills-modules-go-build,target=/root/.cache/go-build \
    --mount=type=cache,id=skills-modules-gomod,target=/go/pkg/mod \
    CGO_ENABLED=0 go build -mod=readonly -buildvcs=false -trimpath -ldflags="-s -w" -o /out/skills ./cmd/skills

FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS runtime
RUN addgroup -S -g 10001 app && adduser -S -D -H -u 10001 -G app app && mkdir -p /var/lib/skills/portfolio && chown -R 10001:10001 /var/lib/skills
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
WORKDIR /app

FROM runtime AS backend
COPY --from=build /out/skills /usr/local/bin/skills
COPY --from=build --chmod=a=rX /src/backend/db ./db
USER 10001:10001
EXPOSE 8081
ENTRYPOINT ["/usr/local/bin/skills"]

FROM runtime AS preview
COPY --from=build /out/skills /usr/local/bin/skills
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/skills", "preview-worker"]
