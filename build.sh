#!/usr/bin/env bash
# Pile Watch — build one or both halves of the stack.
#
#   ./build.sh -b server   build the Rust relay (cargo, release) and
#                          restart the pile-relay systemd service
#   ./build.sh -b client   build the web client (vite -> web-client/dist/);
#                          nginx serves that directory from disk, so no
#                          reload is needed
#   ./build.sh -b all      client, then server
#
# The relay service (pile-relay.service) is WebSocket-only: the web client
# is served by nginx (capstone.afrizallea.dev), which proxies /ws to it.
set -euo pipefail
cd "$(cd "$(dirname "$0")" && pwd)"

usage() {
  cat <<'EOF'
Usage: ./build.sh -b <server|client|all>

  -b server    cargo build --release (server-rust/) + systemctl restart pile-relay
  -b client    npm run build (web-client/ -> dist/, picked up by nginx)
  -b all       client, then server

The service is defined in pile-relay.service (installed to
/etc/systemd/system/). Logs: journalctl -u pile-relay -f
EOF
}

TARGET=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -b) TARGET="${2:?-b needs server|client|all}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown flag: $1" >&2; echo >&2; usage >&2; exit 2 ;;
  esac
done
[[ -n $TARGET ]] || { usage >&2; exit 2; }

build_server() {
  echo "[build] server: cargo build --release"
  (cd server-rust && cargo build --release)
  echo "[build] restarting pile-relay service"
  sudo systemctl restart pile-relay
  sleep 1
  if [[ "$(systemctl is-active pile-relay)" != "active" ]]; then
    echo "[build] service is NOT active — recent log:" >&2
    journalctl -u pile-relay --no-pager -n 10 >&2
    exit 1
  fi
  echo "[build] service active. Recent log:"
  journalctl -u pile-relay --no-pager -n 5
}

build_client() {
  echo "[build] client: npm run build"
  (cd web-client && npm run build)
  echo "[build] done — nginx serves web-client/dist/ (no reload needed)"
}

case "$TARGET" in
  server) build_server ;;
  client) build_client ;;
  all)    build_client; build_server ;;
esac
