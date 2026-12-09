#!/bin/bash
# Disposable user scope only; no existing services or other cgroups changed.
set -euo pipefail
test "$(id -u)" != 0
test -n "${PATZER_TEST_STOCKFISH:-}"
test -x "$PATZER_TEST_STOCKFISH"
unit="patzer-marathon-authority-fixture-$$.scope"
scratch=$(mktemp -d /tmp/patzer-authority.XXXXXX)
trap 'rm -rf "$scratch"' EXIT
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
export PATZER_AUTHORITY_FIXTURE_UNIT="$unit" PATZER_AUTHORITY_SCRATCH="$scratch"
systemd-run --user --scope --quiet --unit="$unit" --property=MemoryMax=768M --property=MemorySwapMax=0 -- bash -c '
  set -euo pipefail
  group=$(sed -n "s/^0:://p" /proc/self/cgroup)
  test "${group##*/}" = "$PATZER_AUTHORITY_FIXTURE_UNIT"
  export STOCKFISH_REQUIRED_CGROUP="$group" STOCKFISH_MAX_CGROUP_MEMORY_MB=1024 STOCKFISH_MAX_ADDRESS_SPACE_MB=1024
  for mode in ledger drift; do
    export DB_PATH="$PATZER_AUTHORITY_SCRATCH/$mode.db"
    export STOCKFISH_SHARED_BUDGET_DB="$PATZER_AUTHORITY_SCRATCH/$mode.ledger"
    node --import tsx scripts/marathon-native-authority.mjs "$mode"
  done
'
