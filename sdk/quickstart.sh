#!/usr/bin/env bash
set -euo pipefail
sdk=$(cd "$(dirname "$0")" && pwd)
if [[ -n $(ls -A) ]]; then echo "Start in an empty directory" >&2; exit 1; fi
node "$sdk/cli.mjs" init .
node "$sdk/cli.mjs" set . level 0.6
node "$sdk/cli.mjs" validate .
node "$sdk/cli.mjs" build .
node "$sdk/cli.mjs" inspect program.mado
node "$sdk/cli.mjs" test .
node "$sdk/cli.mjs" dev .
node "$sdk/cli.mjs" pack .
