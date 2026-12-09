#!/bin/bash
# Dedicated transient user service, with group termination by its supervisor.
# No existing unit is stopped/reconfigured; no manual lease release.
set -euo pipefail
test -n "${PATZER_TEST_STOCKFISH:-}"
test -x "$PATZER_TEST_STOCKFISH"
test "$(id -u)" != 0
scratch=$(mktemp -d /tmp/patzer-supervised-native.XXXXXX)
trap 'rm -rf "$scratch"' EXIT
unit="patzer-marathon-crash-fixture-$$.service"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
set +e
systemd-run --user --wait --pipe --quiet --collect --unit="$unit" --working-directory="$PWD" \
  --property=Type=exec --property=Restart=no --property=KillMode=control-group --property=TimeoutStopSec=2s \
  --property=RuntimeMaxSec=20s --property=MemoryMax=768M --property=MemorySwapMax=0 \
  -- /usr/bin/env -i PATH="$PATH" HOME="$HOME" DB_PATH="$scratch/test.db" SESSION_SECRET=synthetic-native-crash \
  STOCKFISH_PATH="$PATZER_TEST_STOCKFISH" PATZER_TEST_STOCKFISH="$PATZER_TEST_STOCKFISH" \
  STOCKFISH_MAX_ADDRESS_SPACE_MB=1024 STOCKFISH_SHARED_BUDGET_DB="$scratch/ledger.db" \
  PATZER_CRASH_PROOF="$scratch/proof.json" UPDATE_CHECK=0 CHESSCOM_SYNC_MINUTES=0 bash -c '
    set -euo pipefail
    group=$(sed -n "s/^0:://p" /proc/self/cgroup)
    case "$group" in */patzer-marathon-crash-fixture-*.service) ;; *) exit 1;; esac
    export STOCKFISH_REQUIRED_CGROUP="$group" STOCKFISH_MAX_CGROUP_MEMORY_MB=768
    exec node --import tsx scripts/marathon-supervised-native-crash.mjs --crash
  '
rc=$?
set -e
test "$rc" = 17
test -f "$scratch/proof.json"
node scripts/marathon-supervised-native-crash.mjs --verify "$scratch/proof.json" "$scratch/ledger.db"
