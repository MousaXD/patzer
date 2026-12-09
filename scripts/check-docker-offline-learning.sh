#!/usr/bin/env bash
# Disposable native AMD64/ARM64 candidate verification only. No external networking,
# live databases, existing volumes, engine cancellation or release actions.
set -euo pipefail
if [[ $# != 1 || ! $1 =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo 'Usage: check-docker-offline-learning.sh <local immutable image ID>' >&2
  exit 2
fi
image=$1
probe="$(cd "$(dirname "$0")" && pwd)/docker-offline-learning-probe.mjs"
[[ "$(docker image inspect --format '{{.Id}}' "$image")" == "$image" ]]
# Require the image and runner to agree; emulation is not native evidence.
case "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image"):$(uname -m)" in
  linux/amd64:x86_64) expected_arch=x64 ;;
  linux/arm64:aarch64) expected_arch=arm64 ;;
  *) echo 'Native architecture mismatch' >&2; exit 1 ;;
esac
id=''
volume=''
cleanup(){
  local rc=$?
  trap - EXIT
  set +e
  if [[ "$id" =~ ^[0-9a-f]{64}$ ]]; then
    docker stop --time 10 "$id" >/dev/null
    local stop=$?
    docker rm -v "$id" >/dev/null
    local remove=$?
    local remaining remaining_volume='' inspect_rc volume_rc=0
    remaining=$(docker ps -aq --no-trunc --filter "id=$id")
    inspect_rc=$?
    if [[ -n "$volume" ]]; then
      remaining_volume=$(docker volume ls -q --filter "name=^$volume$")
      volume_rc=$?
    fi
    printf 'fixture cleanup: stop=%s remove=%s containerAbsent=%s volumeAbsent=%s\n' "$stop" "$remove" "$([[ -z "$remaining" && "$inspect_rc" == 0 ]] && echo true || echo false)" "$([[ -n "$volume" && -z "$remaining_volume" && "$volume_rc" == 0 ]] && echo true || echo false)"
    if ((stop!=0||remove!=0||inspect_rc!=0||volume_rc!=0)) || [[ -n "$remaining" || -n "$remaining_volume" || -z "$volume" ]]; then
      rc=1
    fi
  fi
  exit "$rc"
}
trap cleanup EXIT
id="$(docker create --pull never --network none --restart no --memory 768m --cpus 1 \
  --env DB_PATH=/app/data/offline.db --env SESSION_SECRET=synthetic-offline-journey \
  --env PORT=8800 --env HOST=0.0.0.0 --env PATZER_EXPECTED_ARCH="$expected_arch" --env ENGINE_BACKEND=local \
  --env STOCKFISH_THREADS=1 --env STOCKFISH_HASH=16 --env UPDATE_CHECK=0 \
  --env CHESSCOM_SYNC_MINUTES=0 --env OIDC_ISSUER= --env OIDC_CLIENT_ID= "$image")"
[[ "$id" =~ ^[0-9a-f]{64}$ ]]
[[ "$(docker inspect --format '{{.Image}}' "$id")" == "$image" ]]
volume="$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/app/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' "$id")"
[[ "$volume" =~ ^[0-9a-f]{64}$ ]]
docker start "$id" >/dev/null
docker exec -i "$id" node --input-type=module - < "$probe"
echo "PASS: offline learning on exact native image $image"
