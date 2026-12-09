#!/bin/bash
# Create only a disposable user-manager scope for the synthetic native probe.
# Never change an existing service, scope, ledger, production DB or process.
set -euo pipefail
test -n "${PATZER_TEST_STOCKFISH:-}"
test -x "$PATZER_TEST_STOCKFISH"
test "$(id -u)" != 0
command -v systemd-run >/dev/null
unit="patzer-marathon-cgroup-fixture-$$.scope"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
systemd-run --user --scope --quiet --unit="$unit" --property=MemoryMax=1536M --property=MemorySwapMax=0 -- bash -c '
  set -euo pipefail
  group=$(sed -n "s/^0:://p" /proc/self/cgroup)
  case "$group" in */patzer-marathon-cgroup-fixture-*.scope) ;; *) echo "Not the dedicated fixture cgroup" >&2; exit 1;; esac
  export STOCKFISH_REQUIRED_CGROUP="$group" STOCKFISH_MAX_CGROUP_MEMORY_MB=1536
  test "$(cat "/sys/fs/cgroup$group/memory.max")" = 1610612736
  test "$(cat "/sys/fs/cgroup$group/memory.swap.max")" = 0
  node --import tsx scripts/marathon-capped-native.mjs
'
