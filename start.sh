#!/usr/bin/env bash
# Starts ac2: checks the toolchain, installs and builds when needed, runs the server and opens
# the UI. Ctrl+C stops it. Your data (projects, settings, credentials) lives in AC2_DATA_DIR
# (default ~/ac2-data) and survives restarts.
#
#   ./start.sh              production build on http://127.0.0.1:4310
#   ./start.sh --dev        dev mode (hot reload) on http://127.0.0.1:5173
#   ./start.sh --no-build   skip the build (start what was built last time)
#   ./start.sh --no-open    do not open the browser
#
# Environment variables (AC2_PORT, AC2_DATA_DIR, …) are passed through; see README.md.
set -euo pipefail

cd "$(dirname "$0")"

MODE=prod
BUILD=1
OPEN=1
for arg in "$@"; do
  case "$arg" in
    --dev) MODE=dev ;;
    --no-build) BUILD=0 ;;
    --no-open) OPEN=0 ;;
    -h | --help)
      awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg (see ./start.sh --help)" >&2
      exit 2
      ;;
  esac
done

PORT="${AC2_PORT:-4310}"
HOST="${AC2_HOST:-127.0.0.1}"
URL_HOST="$HOST"
[ "$HOST" = "0.0.0.0" ] && URL_HOST=127.0.0.1
if [ "$MODE" = dev ]; then URL="http://127.0.0.1:${AC2_DEV_UI_PORT:-5173}"; else URL="http://${URL_HOST}:${PORT}"; fi

say() { printf '\033[1;33m▶\033[0m %s\n' "$*"; }
warn() { printf '\033[1;31m!\033[0m %s\n' "$*" >&2; }

open_browser() {
  [ "$OPEN" = 1 ] || return 0
  if command -v open >/dev/null 2>&1; then open "$1"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1 || true
  fi
}

# --- Node ---------------------------------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  warn "Node.js is not installed. Install Node 22 or newer: https://nodejs.org"
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  warn "Node $(node -v) is too old; ac2 needs Node 22 or newer."
  exit 1
fi

# --- pnpm: the installed one, or the version pinned in package.json via npx ------------------
PNPM_VERSION="$(node -p 'require("./package.json").packageManager.split("@")[1]')"
if command -v pnpm >/dev/null 2>&1; then
  PNPM=(pnpm)
else
  PNPM=(npx --yes "pnpm@${PNPM_VERSION}")
fi

# --- Already running? ----------------------------------------------------------------------
if curl -sf "http://${URL_HOST}:${PORT}/api/health" >/dev/null 2>&1; then
  say "ac2 is already running on port ${PORT}."
  [ "$MODE" = prod ] && open_browser "$URL"
  [ "$MODE" = prod ] && exit 0
  warn "Stop it first to start dev mode on the same API port."
  exit 1
fi

# --- Docker / OrbStack (needed for projects, not for the server itself) ---------------------
DOCKER=""
for d in docker "$HOME/.orbstack/bin/docker"; do
  if command -v "$d" >/dev/null 2>&1 || [ -x "$d" ]; then DOCKER="$d"; break; fi
done
if [ -n "$DOCKER" ] && "$DOCKER" info >/dev/null 2>&1; then
  DOCKER_OK=1
else
  DOCKER_OK=0
  warn "Docker (OrbStack) is not reachable. ac2 starts, but projects cannot be created or run until it is."
fi

# --- Dependencies: only when missing or the lockfile changed --------------------------------
STAMP=node_modules/.ac2-install-stamp
if [ ! -d node_modules ] || [ ! -f "$STAMP" ] || [ pnpm-lock.yaml -nt "$STAMP" ] || [ package.json -nt "$STAMP" ]; then
  say "Installing dependencies…"
  "${PNPM[@]}" install --frozen-lockfile
  touch "$STAMP"
fi

# --- Build ----------------------------------------------------------------------------------
if [ "$MODE" = prod ] && [ "$BUILD" = 1 ]; then
  say "Building…"
  "${PNPM[@]}" -r build >/dev/null
elif [ "$MODE" = prod ] && [ ! -f apps/server/dist/main.js ]; then
  warn "No build found; run without --no-build once."
  exit 1
fi

# The runner lives inside the workspace image: after it changed, the image must be rebuilt
# before agents run (Settings → Build workspace image).
if [ "$DOCKER_OK" = 1 ] && [ -f packages/runner/dist/index.js ]; then
  IMAGE_CREATED="$("$DOCKER" image inspect -f '{{.Created}}' ac2-workspace:latest 2>/dev/null || true)"
  if [ -z "$IMAGE_CREATED" ]; then
    warn "The workspace image is not built yet: open Settings → Build workspace image before creating a project."
  else
    IMAGE_TS="$(node -e 'console.log(Math.floor(Date.parse(process.argv[1]) / 1000))' "$IMAGE_CREATED")"
    RUNNER_TS="$(node -e 'console.log(Math.floor(require("fs").statSync(process.argv[1]).mtimeMs / 1000))' packages/runner/dist/index.js)"
    # The bundle is rewritten by every build; only warn when its content differs from the image's.
    if [ "$RUNNER_TS" -gt "$IMAGE_TS" ] && ! "$DOCKER" run --rm --entrypoint cat ac2-workspace:latest /opt/ac2-runner/index.js 2>/dev/null | cmp -s - packages/runner/dist/index.js; then
      warn "The runner changed since the workspace image was built: open Settings → Build workspace image before starting a run."
    fi
  fi
fi

# --- Run ------------------------------------------------------------------------------------
if [ "$MODE" = dev ]; then
  say "Starting dev mode: UI on ${URL}, API on port ${PORT} (Ctrl+C stops)."
  ( for _ in $(seq 1 60); do curl -sf "$URL" >/dev/null 2>&1 && break; sleep 1; done; open_browser "$URL" ) &
  exec "${PNPM[@]}" dev
fi

say "Starting ac2 on ${URL} (Ctrl+C stops)."
( for _ in $(seq 1 60); do curl -sf "http://${URL_HOST}:${PORT}/api/health" >/dev/null 2>&1 && break; sleep 0.5; done; open_browser "$URL" ) &
NODE_ENV=production exec node apps/server/dist/main.js
