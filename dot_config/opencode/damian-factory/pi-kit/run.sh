#!/bin/zsh -l
# launchd entry point. A login shell, so PATH includes pi, bun, node, pnpm and docker.
set -euo pipefail
DIR="$HOME/.pi/agent/factory"
set -a
source "$DIR/config.env"
set +a
exec bun "$DIR/poll.ts" "$@"
