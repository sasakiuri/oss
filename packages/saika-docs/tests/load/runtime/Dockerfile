# SPDX-License-Identifier: Apache-2.0
# Refresh the Go runtime and the HTTP, compression and telemetry modules with k6.
# For an HTTPS proxy, prebuild here with --secret id=ca-bundle,src=/path/to/public-cas.pem.
FROM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS compiler
WORKDIR /build
COPY go.mod go.sum ./
ENV CGO_ENABLED=0 GOMAXPROCS=2 GOTOOLCHAIN=local GOPROXY=https://proxy.golang.org
RUN --mount=type=secret,id=ca-bundle \
    if [ -f /run/secrets/ca-bundle ]; then export SSL_CERT_FILE=/run/secrets/ca-bundle; fi && \
    go build -trimpath -buildvcs=false -mod=readonly -o /bin/k6 go.k6.io/k6/v2 && go mod verify

FROM scratch
COPY --from=compiler /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=compiler /bin/k6 /usr/bin/k6
USER 12345:12345
ENTRYPOINT ["/usr/bin/k6"]
