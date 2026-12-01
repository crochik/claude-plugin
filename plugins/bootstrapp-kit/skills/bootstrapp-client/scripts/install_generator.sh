#!/usr/bin/env bash
# Copyright (c) 2026 Crochik Software Solutions, LLC. All rights reserved.
# Proprietary; use requires agreement to CSS license terms and prior written
# authorization from CSS. See LICENSE.
# Install the BootstrApp API client generator (`openapi-gen`) from the
# download url the bootstrapp MCP server's `get_client_generator` returns.
# Same layout as the generator's own install script, so either one's
# installs are found by generate_api.sh.
#
# Usage:
#   install_generator.sh <version> <url>
#
# Arguments:
#   $1  The `version` from get_client_generator (e.g. v4).
#   $2  The `url` from get_client_generator (presigned, valid 10 minutes).
#
# Settings:
#   OPENAPI_GEN_HOME  where releases are unpacked (default ~/.local/share/openapi-gen)
#
# Prints the path of the installed executable. Does nothing when that
# version is already installed.

set -euo pipefail

log() { printf '[install_generator] %s\n' "$*" >&2; }
die() { log "error: $*"; exit 1; }

[ "$#" -eq 2 ] || die "usage: $0 <version> <url>"

version="$1"
url="$2"
home="${OPENAPI_GEN_HOME:-$HOME/.local/share/openapi-gen}"

case "$version" in
    ""|*/*|.*) die "invalid version: $version" ;;
esac

target="$home/$version"
exe="$target/openapi-gen/openapi-gen"

if [ -x "$exe" ]; then
    log "openapi-gen $version already installed"
    printf '%s\n' "$exe"
    exit 0
fi

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v tar >/dev/null 2>&1 || die "tar is required"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# no Authorization header: the url is presigned
curl -fsSL -o "$tmp/openapi-gen.tar.gz" "$url" \
    || die "download failed (the url expires after 10 minutes: call get_client_generator again)"
mkdir -p "$tmp/x"
tar -xzf "$tmp/openapi-gen.tar.gz" -C "$tmp/x"
[ -f "$tmp/x/openapi-gen/openapi-gen" ] || die "the archive has no openapi-gen/openapi-gen"
chmod +x "$tmp/x/openapi-gen/openapi-gen"

mkdir -p "$home"
rm -rf "$target"
mv "$tmp/x" "$target"

log "openapi-gen $version installed in $target/openapi-gen"
printf '%s\n' "$exe"
