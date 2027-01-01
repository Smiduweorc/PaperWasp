# Egress proxy for webhooks. It refuses private, loopback and link-local addresses, also
# behind a public name. Allow an internal receiver with: --allow-address=10.1.2.3:443
FROM golang:1.26-alpine@sha256:4d2cf55d41880773be5cf6ad35fbdd53d3555d44e476a7892594482eac973bbe AS build
# v1.0.1 plus two commits of its v1 branch, the second with security fixes in dependencies.
ADD https://github.com/stripe/smokescreen.git#d611b7808ae6d1bd3c709be226ce96c1027e062a /src
WORKDIR /src
RUN CGO_ENABLED=0 go build -mod=vendor -trimpath -ldflags="-s -w" -o /smokescreen .

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=build /smokescreen /smokescreen
COPY --from=build /src/LICENSE* /licenses/
USER nonroot
EXPOSE 4750
ENTRYPOINT ["/smokescreen", "--listen-ip=0.0.0.0", "--listen-port=4750"]
