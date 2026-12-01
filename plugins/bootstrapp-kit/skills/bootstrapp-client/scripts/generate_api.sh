#!/usr/bin/env bash
# Copyright (c) 2026 Crochik Software Solutions, LLC. All rights reserved.
# Proprietary; use requires agreement to CSS license terms and prior written
# authorization from CSS. See LICENSE.
# Generate a typed API client from a saved OpenAPI spec with the BootstrApp
# client generator (`openapi-gen`, installed with install_generator.sh).
#
# Usage:
#   generate_api.sh <absolute_path_to_openapi_spec> <output_directory> <build> [openapi-gen options...]
#
# Arguments:
#   $1  Absolute path to the OpenAPI spec file (.json or .yaml).
#   $2  Directory where generated client files will be written. Created
#       if it does not exist. Existing contents may be overwritten.
#   $3  A built-in build (typescript, typescript-dts, dart, flutter,
#       csharp, ...) or the path of a build-*.yaml file.
#   ... Passed on to openapi-gen (e.g. --namespace <ns> --client-name <name>).
#
# Settings:
#   OPENAPI_GEN          the executable to use
#   OPENAPI_GEN_VERSION  the installed version to use (default: `openapi-gen`
#                        on PATH, else the newest one installed)
#   OPENAPI_GEN_HOME     where releases are unpacked (default ~/.local/share/openapi-gen)

set -euo pipefail

log() { printf '[generate_api] %s\n' "$*" >&2; }
die() { log "error: $*"; exit 1; }

[ "$#" -ge 3 ] || die "usage: $0 <absolute_path_to_openapi_spec> <output_directory> <build> [openapi-gen options...]"

spec_path="$1"
output_dir="$2"
build="$3"
shift 3

case "$spec_path" in
    /*) ;;
    *)  die "spec path must be absolute, got: $spec_path" ;;
esac

[ -f "$spec_path" ] || die "spec file does not exist: $spec_path"

home="${OPENAPI_GEN_HOME:-$HOME/.local/share/openapi-gen}"
generator="${OPENAPI_GEN:-}"
if [ -z "$generator" ] && [ -n "${OPENAPI_GEN_VERSION:-}" ]; then
    generator="$home/$OPENAPI_GEN_VERSION/openapi-gen/openapi-gen"
    [ -x "$generator" ] || die "openapi-gen $OPENAPI_GEN_VERSION is not installed (get_client_generator, then install_generator.sh)"
fi
if [ -z "$generator" ] && command -v openapi-gen >/dev/null 2>&1; then
    generator="$(command -v openapi-gen)"
fi
if [ -z "$generator" ] && [ -d "$home" ]; then
    newest="$(ls -1 "$home" 2>/dev/null | sort -V | tail -n 1 || true)"
    [ -n "$newest" ] && [ -x "$home/$newest/openapi-gen/openapi-gen" ] && generator="$home/$newest/openapi-gen/openapi-gen"
fi
[ -n "$generator" ] && [ -x "$generator" ] \
    || die "openapi-gen not found: call the bootstrapp MCP tool get_client_generator, then install_generator.sh <version> <url>"

mkdir -p "$output_dir"

log "spec:      $spec_path"
log "output:    $output_dir"
log "build:     $build"
log "generator: $generator"

exec "$generator" "$build" --input "$spec_path" --output "$output_dir" "$@"
