#!/usr/bin/env bash
# Copyright (c) 2026 Crochik Software Solutions, LLC. All rights reserved.
# Proprietary; use requires agreement to CSS license terms and prior written
# authorization from CSS. See LICENSE.
# Install the BootstrApp API client generator (`openapi-gen`, a
# self-contained executable packaged as a .tar.gz with its templates/,
# languages/ and build-*.yaml) from its public download url. Same layout as
# the generator's own install script, so generate_api.sh finds either one's
# installs.
#
# Usage:
#   install_generator.sh [--update] [url]
#
# Arguments:
#   --update  Download again even when a version is already installed.
#   url       The archive to install. Default: $OPENAPI_GEN_URL, else the
#             BootstrApp MCP host url below, which streams the generator's
#             latest release. `{platform}` in it is replaced with this
#             machine's (linux-x64, linux-arm64, osx-arm64).
#
# Settings:
#   OPENAPI_GEN_URL   the archive url (see above)
#   OPENAPI_GEN_HOME  where releases are unpacked (default ~/.local/share/openapi-gen)
#
# Prints the path of the installed executable (its version is the folder
# above openapi-gen/).

set -euo pipefail

DEFAULT_URL="https://kit.bootstrapp.cloud/ClientGenerator/openapi-gen-{platform}.tar.gz"

log() { printf '[install_generator] %s\n' "$*" >&2; }
die() { log "error: $*"; exit 1; }

update=false
if [ "${1:-}" = "--update" ]; then update=true; shift; fi
[ "$#" -le 1 ] || die "usage: $0 [--update] [url]"

url="${1:-${OPENAPI_GEN_URL:-$DEFAULT_URL}}"
home="${OPENAPI_GEN_HOME:-$HOME/.local/share/openapi-gen}"

newest_installed() {
    [ -d "$home" ] || return 0
    local v
    for v in $(ls -1 "$home" 2>/dev/null | sort -rV); do
        if [ -x "$home/$v/openapi-gen/openapi-gen" ]; then
            printf '%s\n' "$home/$v/openapi-gen/openapi-gen"
            return 0
        fi
    done
}

if [ "$update" = false ]; then
    existing="$(newest_installed)"
    if [ -n "$existing" ]; then
        log "already installed (--update to download again)"
        printf '%s\n' "$existing"
        exit 0
    fi
fi

case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)              platform=linux-x64 ;;
    Linux-aarch64|Linux-arm64) platform=linux-arm64 ;;
    Darwin-arm64)              platform=osx-arm64 ;;
    *) die "no build for $(uname -s) $(uname -m)" ;;
esac
url="${url//\{platform\}/$platform}"

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v tar >/dev/null 2>&1 || die "tar is required"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

log "downloading $url"
curl -fsSL -o "$tmp/openapi-gen.tar.gz" "$url" || die "download failed: $url"
mkdir -p "$tmp/x"
tar -xzf "$tmp/openapi-gen.tar.gz" -C "$tmp/x"
[ -f "$tmp/x/openapi-gen/openapi-gen" ] || die "the archive has no openapi-gen/openapi-gen"
chmod +x "$tmp/x/openapi-gen/openapi-gen"

# the release workflow writes its tag to openapi-gen/VERSION
version="$(tr -d '[:space:]' < "$tmp/x/openapi-gen/VERSION" 2>/dev/null || true)"
case "$version" in
    ""|*/*|.*) version="unversioned-$(date +%Y%m%d%H%M%S)" ;;
esac

target="$home/$version"
mkdir -p "$home"
rm -rf "$target"
mv "$tmp/x" "$target"

log "openapi-gen $version installed in $target/openapi-gen"
printf '%s\n' "$target/openapi-gen/openapi-gen"
