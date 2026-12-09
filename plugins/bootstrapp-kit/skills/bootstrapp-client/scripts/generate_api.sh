#!/usr/bin/env bash
# Copyright (c) 2026 Crochik Software Solutions, LLC. All rights reserved.
# Proprietary; use requires agreement to CSS license terms and prior written
# authorization from CSS. See LICENSE.
# Generate a typed API client from a saved OpenAPI spec with the BootstrApp
# client generator (`openapi-gen`, installed with install_generator.sh).
#
# Usage:
#   generate_api.sh [--clean] <absolute_path_to_openapi_spec> <output_directory> <build> [openapi-gen options...]
#
# Arguments:
#   --clean  Empty the output directory first, so files the generator no
#            longer makes (a removed class or action) don't linger. Only for
#            a directory that holds nothing but generated code; refused when
#            it is a repository root or holds a .git folder.
#   $1  Absolute path to the OpenAPI spec file (.json or .yaml).
#   $2  Directory where generated client files will be written. Created
#       if it does not exist. Existing contents may be overwritten.
#   $3  A stock build (typescript, typescript-dts, dart, flutter, csharp,
#       pi; the build-*.yaml files next to the installed executable) or the
#       path of a build YAML file of your own. Its templatePath and
#       languages are resolved from that file's folder.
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

clean=false
if [ "${1:-}" = "--clean" ]; then clean=true; shift; fi

[ "$#" -ge 3 ] || die "usage: $0 [--clean] <absolute_path_to_openapi_spec> <output_directory> <build> [openapi-gen options...]"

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
    [ -x "$generator" ] || die "openapi-gen $OPENAPI_GEN_VERSION is not installed (install_generator.sh)"
fi
if [ -z "$generator" ] && command -v openapi-gen >/dev/null 2>&1; then
    generator="$(command -v openapi-gen)"
fi
if [ -z "$generator" ] && [ -d "$home" ]; then
    newest="$(ls -1 "$home" 2>/dev/null | sort -V | tail -n 1 || true)"
    [ -n "$newest" ] && [ -x "$home/$newest/openapi-gen/openapi-gen" ] && generator="$home/$newest/openapi-gen/openapi-gen"
fi
[ -n "$generator" ] && [ -x "$generator" ] \
    || die "openapi-gen not found: run install_generator.sh first"

if [ "$clean" = true ] && [ -d "$output_dir" ]; then
    resolved="$(cd "$output_dir" && pwd -P)"
    case "$resolved" in
        /|"$HOME"|"$(pwd -P)") die "--clean refused for $resolved" ;;
    esac
    [ ! -e "$resolved/.git" ] || die "--clean refused: $resolved holds .git"
    if command -v git >/dev/null 2>&1 \
        && top="$(git -C "$resolved" rev-parse --show-toplevel 2>/dev/null)" \
        && [ "$(cd "$top" && pwd -P)" = "$resolved" ]; then
        die "--clean refused: $resolved is a repository root"
    fi
    log "clean:     emptying $resolved"
    find "$resolved" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
fi

mkdir -p "$output_dir"

log "spec:      $spec_path"
log "output:    $output_dir"
log "build:     $build"
log "generator: $generator"

exec "$generator" "$build" --input "$spec_path" --output "$output_dir" "$@"
