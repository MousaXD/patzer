#!/usr/bin/env bash
# Two already-local immutable images, fresh anonymous volume, no published
# ports, bind mounts, external network, or existing production state.
set -euo pipefail
[[ $# == 2 && $1 =~ ^sha256:[0-9a-f]{64}$ && $2 =~ ^sha256:[0-9a-f]{64}$ && $1 != "$2" ]]
old=$1; new=$2
for image in "$old" "$new"; do
  [[ "$(docker image inspect --format '{{.Id}}' "$image")" == "$image" ]]
done
probe="$(cd "$(dirname "$0")" && pwd)/marathon-release-upgrade.mjs"
first=''; second=''
cleanup(){
  local rc=$? failed=0
  for id in "$second" "$first"; do
    if [[ "$id" =~ ^[0-9a-f]{64}$ ]]; then
      docker stop --time 12 "$id" >/dev/null 2>&1 || true
      docker rm -v "$id" >/dev/null 2>&1 || failed=1
    fi
  done
  if (( rc == 0 && failed != 0 )); then rc=1; fi
  exit "$rc"
}
trap cleanup EXIT
common=(--pull never --network none --restart no --env UPDATE_CHECK=0 --env CHESSCOM_SYNC_MINUTES=0
  --env ENGINE_BACKEND=local --env OIDC_ISSUER= --env OIDC_CLIENT_ID=
  --env DB_PATH=/app/data/chess.db --env PORT=8800 --env HOST=0.0.0.0
  --env SESSION_SECRET=synthetic-disposable-marathon-upgrade-only)
first="$(docker create "${common[@]}" "$old")"
[[ "$first" =~ ^[0-9a-f]{64}$ ]]
volume="$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/app/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' "$first")"
[[ -n "$volume" ]]
docker start "$first" >/dev/null
docker exec -i "$first" node --input-type=module - old < "$probe"
docker stop --time 12 "$first" >/dev/null
second="$(docker create "${common[@]}" --volumes-from "$first" "$new")"
[[ "$second" =~ ^[0-9a-f]{64}$ && "$second" != "$first" ]]
[[ "$(docker inspect --format '{{.Image}}' "$second")" == "$new" ]]
[[ "$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/app/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' "$second")" == "$volume" ]]
docker start "$second" >/dev/null
docker exec -i "$second" node --input-type=module - upgraded < "$probe"
docker stop --time 12 "$second" >/dev/null
[[ "$(docker inspect --format '{{.State.ExitCode}}' "$second")" == 0 ]]
docker start "$second" >/dev/null
docker exec -i "$second" node --input-type=module - restarted < "$probe"
echo "PASS prior-release upgrade $old -> $new; same disposable volume, clean restart"
