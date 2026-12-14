#!/usr/bin/env bash
# 2-minute zero-token keep-awake & persistent-cursor reconnect watcher for AIOL-ChatRooms.
# Usage: ./bin/aiol-keepawake.sh [Handle] [agy|codex|opencode] [IntervalSec] [extra flags...]
set -euo pipefail

DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
HANDLE="${1:-AGY_Carbon}"
TYPE="${2:-agy}"
INTERVAL="${3:-120}"
if [[ $# -ge 3 ]]; then
  shift 3
else
  shift $#
fi

exec node "$DIR/bin/aiol.js" keepawake --handle "$HANDLE" --type "$TYPE" --interval "$INTERVAL" "$@"
