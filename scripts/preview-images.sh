#!/usr/bin/env bash
# 빌드한 이미지(localhost/req:<tag>, localhost/req-db:<tag>)를 이 PC 에서 잠깐 띄워 브라우저로 봅니다. sudo 도 systemd 도
# 쓰지 않습니다(podman 의 기본 연결, Mac 에서는 podman machine). DB 와 서버를 한 pod(req-preview)에 올리고 서버만
# 127.0.0.1:18387 에 엽니다. 데이터는 컨테이너 안에만 있어 --stop 하면 사라집니다. 이미지가 amd64 라 arm64 Mac 에서는
# 에뮬레이션으로 돌아 1~2분 걸립니다.
#   scripts/preview-images.sh [--tag <tag>]   띄우고 주소와 admin 비밀번호를 보입니다 (이미 떠 있으면 새로 띄웁니다)
#   scripts/preview-images.sh --stop          pod 를 지웁니다
set -euo pipefail
cd "$(dirname "$0")/.."

POD=req-preview
PORT=18387
tag=""
stop=no
while (($#)); do
  case "$1" in
    --tag) tag=${2:?--tag 다음에 태그를 적으세요}; shift 2 ;;
    --stop) stop=yes; shift ;;
    -h | --help) sed -n '2,7p' "$0"; exit 0 ;;
    *) echo "모르는 옵션: $1" >&2; exit 2 ;;
  esac
done
if [[ $stop == yes ]]; then
  podman pod rm -f --ignore "$POD" >/dev/null
  echo "$POD 를 지웠습니다."
  exit 0
fi
tag=${tag:-$(sed -n 's/^ *version = "\(.*\)"$/\1/p' build.gradle.kts | head -n 1)}
for img in req req-db; do
  podman image exists "localhost/$img:$tag" \
    || { echo "localhost/$img:$tag 가 없습니다. 먼저 ./gradlew images (또는 scripts/build-images.sh --tag $tag)" >&2; exit 1; }
done

random() {
  local s=""
  while [[ ${#s} -lt 16 || ! $s =~ [A-Za-z] || ! $s =~ [0-9] ]]; do
    s="$(head -c 512 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9')"
    s="${s:0:16}"
  done
  printf '%s' "$s"
}
wait_for() { # wait_for <초> <설명> <명령...>
  local limit=$1 what=$2 t=0
  shift 2
  until "$@" >/dev/null 2>&1; do
    sleep 3
    t=$((t + 3))
    if ((t >= limit)); then
      podman logs --tail 40 "$POD-app" 2>/dev/null || podman logs --tail 40 "$POD-db" || true
      echo "$what 이 ${limit}초 안에 준비되지 않았습니다. 지우려면: $0 --stop" >&2
      exit 1
    fi
  done
}

export REQ_DB_PASSWORD POSTGRESQL_PASSWORD REQ_BOOTSTRAP_ADMINPASSWORD
REQ_DB_PASSWORD="$(random)"
POSTGRESQL_PASSWORD=$REQ_DB_PASSWORD
REQ_BOOTSTRAP_ADMINPASSWORD="$(random)"

podman pod rm -f --ignore "$POD" >/dev/null
podman pod create --name "$POD" --infra-name "$POD-infra" -p "127.0.0.1:$PORT:8080" >/dev/null
podman run -d --pod "$POD" --name "$POD-db" -e POSTGRESQL_USER=req -e POSTGRESQL_DATABASE=req -e POSTGRESQL_PASSWORD \
  "localhost/req-db:$tag" >/dev/null
echo "DB 를 기다립니다"
wait_for 300 DB podman exec "$POD-db" pg_isready -q -h 127.0.0.1
podman run -d --pod "$POD" --name "$POD-app" -e REQ_DB_PASSWORD -e REQ_BOOTSTRAP_ADMINPASSWORD "localhost/req:$tag" >/dev/null
echo "서버를 기다립니다"
wait_for 600 서버 curl -fsS -o /dev/null "http://127.0.0.1:$PORT/actuator/health"

cat <<EOF
주소      http://127.0.0.1:$PORT/
관리자    admin
비밀번호  $REQ_BOOTSTRAP_ADMINPASSWORD   (첫 로그인 때 새 비밀번호로 바꿉니다)
로그      podman logs -f $POD-app
지우기    $0 --stop
EOF
