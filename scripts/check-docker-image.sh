#!/usr/bin/env bash
# For an isolated Docker QA runner only. No build, pull, push, host ports,
# host mounts, existing volumes, or provider network access.
set -euo pipefail
if [[ $# != 1 || ! $1 =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo 'Usage: check-docker-image.sh <local immutable image ID>' >&2
  exit 2
fi
image=$1
probe="$(cd "$(dirname "$0")" && pwd)/docker-runtime-probe.mjs"
[[ "$(docker image inspect --format '{{.Id}}' "$image")" == "$image" ]]
# Require the image and runner to agree; emulation is not native evidence.
case "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image"):$(uname -m)" in
  linux/amd64:x86_64) expected_arch=x64 ;;
  linux/arm64:aarch64) expected_arch=arm64 ;;
  *) echo 'Native architecture mismatch' >&2; exit 1 ;;
esac
first=''
second=''
cleanup() {
  local rc=$? cleanup_failed=0
  # Only IDs returned by this invocation's create commands.
  for id in "$second" "$first"; do
    if [[ "$id" =~ ^[0-9a-f]{64}$ ]]; then
      docker stop --time 10 "$id" >/dev/null 2>&1 || true
      docker rm -v "$id" >/dev/null 2>&1 || { echo "Fixture cleanup failed for $id" >&2; cleanup_failed=1; }
    fi
  done
  if (( rc == 0 && cleanup_failed != 0 )); then rc=1; fi
  exit "$rc"
}
trap cleanup EXIT
common=(--pull never --network none --restart no
  --env UPDATE_CHECK=0 --env CHESSCOM_SYNC_MINUTES=0
  --env PATZER_EXPECTED_ARCH="$expected_arch" --env ENGINE_BACKEND=local --env OIDC_ISSUER= --env OIDC_CLIENT_ID=
  --env DB_PATH=/app/data/chess.db --env PORT=8800 --env HOST=0.0.0.0
  --env SESSION_SECRET=)
first="$(docker create "${common[@]}" "$image")"
[[ "$first" =~ ^[0-9a-f]{64}$ ]]
[[ "$(docker inspect --format '{{.Image}}' "$first")" == "$image" ]]
volume="$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/app/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' "$first")"
[[ -n "$volume" ]]
docker start "$first" >/dev/null
docker exec -i "$first" node --input-type=module - fresh < "$probe"
# Stop only the fixture created above, after its requests have completed.
# This tests persisted state, not shutdown under in-flight engine work.
docker stop --time 10 "$first" >/dev/null
second="$(docker create "${common[@]}" --volumes-from "$first" "$image")"
[[ "$second" =~ ^[0-9a-f]{64}$ && "$second" != "$first" ]]
[[ "$(docker inspect --format '{{.Image}}' "$second")" == "$image" ]]
[[ "$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/app/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' "$second")" == "$volume" ]]
docker start "$second" >/dev/null
docker exec -i "$second" node --input-type=module - reused < "$probe"
echo "PASS: local immutable image $image; fresh and reused disposable volume"
