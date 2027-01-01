# One image per converter family: docker build --target image|document|media|ebook|data|clamd worker/
# Debian packages are not pinned. Rebuild weekly without the cache to get security fixes.

ARG TARGETARCH

FROM golang:1.27-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /paperwasp-worker .

# Searches files that are too large for ClamAV. An upstream binary: raise it by hand.
FROM scratch AS yara-amd64
ADD --checksum=sha256:d41f47bf8f22fd68c70ca4d72c1d26276a81b247b23afb48acc19944ac2a3cd8 \
	https://github.com/VirusTotal/yara-x/releases/download/v1.25.0/yara-x-v1.25.0-x86_64-unknown-linux-gnu.tar.gz /yara.tar.gz

FROM scratch AS yara-arm64
ADD --checksum=sha256:06d73202cfccaa842c883083988812fe1e484241f563f41a2c0bfcd2d33a51c4 \
	https://github.com/VirusTotal/yara-x/releases/download/v1.25.0/yara-x-v1.25.0-aarch64-unknown-linux-gnu.tar.gz /yara.tar.gz

FROM yara-${TARGETARCH} AS yara-archive
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS yara
COPY --from=yara-archive /yara.tar.gz /
RUN tar --extract --gzip --file=/yara.tar.gz yr

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS base
COPY --from=yara /yr /usr/local/bin/yr
COPY image/yara/ /usr/local/share/paperwasp/yara/
COPY THIRD_PARTY_NOTICES /usr/local/share/paperwasp/
RUN apt-get update \
	&& apt-get install --yes --no-install-recommends bubblewrap ca-certificates \
	&& rm -rf /var/lib/apt/lists/* \
	&& useradd --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin worker \
	&& install --directory --owner=worker --group=worker --mode=0700 /scratch
ENTRYPOINT ["/usr/local/bin/paperwasp-worker"]
EXPOSE 9100

FROM base AS image
# The deleted modules read formats that are not on offer.
RUN apt-get update \
	&& apt-get install --yes --no-install-recommends \
		libvips-tools libheif-plugin-libde265 libheif-plugin-dav1d libheif-plugin-aomenc \
		fontconfig fonts-dejavu-core fonts-liberation \
	&& rm -rf /var/lib/apt/lists/* /usr/lib/*/vips-modules-*/vips-openslide.so /usr/lib/*/vips-modules-*/vips-poppler.so /usr/lib/*/vips-modules-*/vips-jxl.so \
	&& fc-cache --system-only
COPY image/magick/ /usr/local/share/paperwasp/magick/
COPY --from=build /paperwasp-worker /usr/local/bin/
USER worker

# Debian's build cannot write DOCX and ODT with --sandbox, because it keeps their templates in
# files. This one has them built in. It gets no updates from Debian: raise it by hand.
FROM base AS pandoc-amd64
ADD --checksum=sha256:b1b952cf00581713d9141f571b1855bc40fc766061ea97e51bba6f48efa0ddac \
	https://github.com/jgm/pandoc/releases/download/3.15/pandoc-3.15-linux-amd64.tar.gz /pandoc.tar.gz

FROM base AS pandoc-arm64
ADD --checksum=sha256:715e5137b7594c243c4f5462ebae6d62d9d3f5bfa826f4ae833ade5e40a07052 \
	https://github.com/jgm/pandoc/releases/download/3.15/pandoc-3.15-linux-arm64.tar.gz /pandoc.tar.gz

FROM pandoc-${TARGETARCH} AS pandoc
RUN tar --extract --gzip --file=/pandoc.tar.gz --strip-components=2 pandoc-3.15/bin/pandoc

FROM base AS document
RUN apt-get update \
	&& apt-get install --yes --no-install-recommends \
		libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui poppler-utils \
		fontconfig fonts-dejavu-core fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto-core fonts-noto-cjk \
	&& rm -rf /var/lib/apt/lists/* \
	&& fc-cache --system-only
COPY --from=pandoc /pandoc /usr/bin/pandoc
COPY image/libreoffice/paperwasp.xcd /usr/lib/libreoffice/share/registry/
COPY --from=build /paperwasp-worker /usr/local/bin/
USER worker

FROM base AS media
RUN apt-get update \
	&& apt-get install --yes --no-install-recommends ffmpeg \
	&& rm -rf /var/lib/apt/lists/*
COPY --from=build /paperwasp-worker /usr/local/bin/
USER worker

FROM base AS ebook
RUN apt-get update \
	&& apt-get install --yes --no-install-recommends \
		calibre fontconfig fonts-dejavu-core fonts-liberation fonts-noto-core fonts-noto-cjk \
	&& rm -rf /var/lib/apt/lists/* \
	&& fc-cache --system-only
COPY --from=build /paperwasp-worker /usr/local/bin/
USER worker

FROM base AS data
COPY --from=build /paperwasp-worker /usr/local/bin/
USER worker

# The scanner, and with the entry point "freshclam" the job that updates its signatures.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS clamd
RUN apt-get update \
	&& apt-get install --yes --no-install-recommends clamav-daemon clamav-freshclam ca-certificates \
	&& rm -rf /var/lib/apt/lists/* \
	&& install --directory --owner=clamav --group=clamav /run/clamav /var/lib/clamav
COPY image/clamav/clamd.conf /etc/clamav/clamd.conf
USER clamav
VOLUME /run/clamav /var/lib/clamav
ENTRYPOINT ["clamd"]
