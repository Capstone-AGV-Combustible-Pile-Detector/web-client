#!/usr/bin/env bash
# Pile Watch — one-command local runner.
#
# Starts the mock foxglove bridge (a stand-in for the Pi) and pile-relay.
# The relay serves the built web client at / and the relay WebSocket at
# /ws on the same port, so one process serves the whole stack:
#
#   ./run.sh  →  open http://localhost:18080  (Connect dialog: relay,
#                address "localhost:18080" — or leave empty for demo data)
#
# Ctrl+C (or killing this script) stops everything.
set -euo pipefail
cd "$(cd "$(dirname "$0")" && pwd)"

MOCK_PORT=18765

usage() {
  cat <<'EOF'
Usage: ./run.sh [--bridge URL] [--port N] [--no-build] [--help]

  (no args)      mock foxglove bridge (127.0.0.1:18765) + relay, serving
                 the web client at http://localhost:18080/
  --bridge URL   relay talks to that bridge instead of the mock
                 (ws://… or wss://…; a bare host:port gets ws://)
  --port N       relay listen port (default 18080)
  --no-build     skip the web build (dist/ must already exist)

Ctrl+C (or killing this script) stops everything.
EOF
}

BRIDGE=""
PORT=18080
NO_BUILD=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --bridge)   BRIDGE="${2:?--bridge needs a URL}"; shift 2 ;;
    --port)     PORT="${2:?--port needs a number}"; shift 2 ;;
    --no-build) NO_BUILD=1; shift ;;
    -h|--help)  usage; exit 0 ;;
    *) echo "unknown flag: $1" >&2; echo >&2; usage >&2; exit 2 ;;
  esac
done

# Bare host:port → ws:// (the relay needs a full URL for the bridge client).
case "$BRIDGE" in
  ws://*|wss://*) ;;
  *) [[ -n $BRIDGE ]] && BRIDGE="ws://$BRIDGE" ;;
esac

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

if port_busy "$PORT"; then
  echo "[run] port $PORT is already in use — is a relay (or something else) running?" >&2
  exit 1
fi
if [[ -z $BRIDGE ]] && port_busy "$MOCK_PORT"; then
  echo "[run] port $MOCK_PORT is already in use — is a mock bridge running?" >&2
  exit 1
fi

# 1. Web client build (dist/). Built when missing; --no-build requires it.
if [[ $NO_BUILD -eq 1 ]]; then
  [[ -f web-client/dist/index.html ]] || {
    echo "[run] --no-build given but web-client/dist/index.html is missing — run once without it" >&2
    exit 1
  }
elif [[ ! -f web-client/dist/index.html ]]; then
  echo "[run] building web client (first run)..."
  (cd web-client && npm run build)
fi

# 2. Relay binary (debug build; already built by earlier cargo runs).
RELAY_BIN=server-rust/target/debug/pile-relay
[[ -x $RELAY_BIN ]] || {
  echo "[run] building pile-relay (first run)..."
  (cd server-rust && cargo build)
}

MOCK_PID=""
RELAY_PID=""
cleanup() {
  [[ -n $MOCK_PID  ]] && kill "$MOCK_PID"  2>/dev/null || true
  [[ -n $RELAY_PID ]] && kill "$RELAY_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup INT TERM HUP

# 3. Mock bridge (skipped when --bridge points at a real one).
if [[ -z $BRIDGE ]]; then
  echo "[run] mock bridge on ws://127.0.0.1:$MOCK_PORT (simulating the Pi)"
  ( cd server-rust && exec ./target/debug/examples/mock_bridge ) &
  MOCK_PID=$!
  BRIDGE="ws://127.0.0.1:$MOCK_PORT"
fi

# 4. Relay: web client at /, relay protocol at /ws, same port.
echo "[run] relay on http://localhost:$PORT/  (ws at /ws, bridge: $BRIDGE)"
FOXGLOVE_BRIDGE="$BRIDGE" RELAY_PORT="$PORT" WEB_DIR="web-client/dist" \
  "$RELAY_BIN" &
RELAY_PID=$!

# Wait for the relay; whatever ends it (Ctrl+C, crash, kill) cleans up.
set +e
wait "$RELAY_PID"
rc=$?
set -e
cleanup
exit $(( rc > 128 ? 1 : rc ))
