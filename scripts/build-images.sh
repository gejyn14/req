#!/usr/bin/env bash
# req 컨테이너 이미지 두 개를 linux/amd64 로 빌드하고, Trivy(Harbor 의 기본 검사기)로 검사하고, Harbor 로 옮길 파일을
# build/dist/images 에 씁니다. ./gradlew images 도 이 스크립트를 부릅니다.
#   req:<tag>     서버. 바탕 alpine:3.24 + OpenJDK 25 (apk), VM 설치 스크립트(install)가 들어 있습니다
#   req-db:<tag>  PostgreSQL 18. 바탕 alpine:3.24 + PostgreSQL 18 (apk)
# 두 이미지 모두 빌드할 때 OS 패키지를 최신 보안 수정으로 올립니다(--no-cache 로 매번 새로, --layers=false 로 중간 이미지 없이).
#
# 결과 (build/dist/images)
#   req-<tag>.tar.gz.part-aa ...      podman save 를 gzip 하고 140MB 씩 나눈 것 (폐쇄망 반입 한도가 파일당 150MB)
#   req-db-<tag>.tar.gz.part-aa ...
#   SHA256SUMS                        나눈 파일의 SHA-256
#   push-images.sh                    Harbor 에 올리는 스크립트 (scripts/push-images.sh)
#   trivy-req-<tag>.json, trivy-req-db-<tag>.json, trivy-version.txt   검사 결과 전체와 Trivy·DB 버전
# 다음 중 하나라도 있으면 그 목록을 보이고 실패합니다.
#   - 고칠 수 있는 CVE(고친 버전이 나온 것). 심각도는 가리지 않습니다.
#   - HIGH, CRITICAL CVE. 고친 버전이 아직 없어도 실패합니다.
#
# 사용법: scripts/build-images.sh [--tag <tag>] [--local <registry>]
#   --local <registry>  같은 Containerfile 로 podman 이 도는 기계(Mac 의 podman machine 등)의 아키텍처(linux/arm64 등) 이미지를
#                       만들어 <registry>/req:<tag>, <registry>/req-db:<tag> 로만 태그합니다(예: localhost/dev8080). 개발 서버용입니다.
#                       검사와 build/dist/images 는 건너뛰고, Harbor 로 옮길 localhost/req:*, localhost/req-db:* 는 건드리지 않습니다.
#                       설치: sudo podman run --rm --network none <registry>/req:<tag> install | sudo bash -s -- --registry <registry> --no-pull
# 환경 변수: REQ_JAR (서버 jar. 없으면 ./gradlew :server:bootJar 로 만듭니다), TRIVY_CACHE (기본 ~/.cache/req-trivy)
set -euo pipefail
cd "$(dirname "$0")/.."

# Trivy 0.76.2 (2026-11-05). 바꿀 때는 나온 지 14일이 지난 버전을 다이제스트로 적습니다.
TRIVY_IMAGE=docker.io/aquasec/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb
TRIVY_CACHE="${TRIVY_CACHE:-$HOME/.cache/req-trivy}"
PART_SIZE=140m

tag="" local_registry=""
while (($#)); do
  case "$1" in
    --tag) tag=${2:?--tag 다음에 태그를 적으세요}; shift 2 ;;
    --local) local_registry=${2:?--local 다음에 이미지 이름의 앞부분을 적으세요 (예: localhost/dev8080)}; shift 2 ;;
    -h | --help) sed -n '2,23p' "$0"; exit 0 ;;
    *) echo "모르는 옵션: $1" >&2; exit 2 ;;
  esac
done
version="$(sed -n 's/^ *version = "\(.*\)"$/\1/p' build.gradle.kts | head -n 1)"
tag=${tag:-$version}
[[ $tag =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || { echo "태그가 올바르지 않습니다: $tag" >&2; exit 2; }
# 이미지 이름의 앞부분과 아키텍처. --local 은 경로가 하나 이상 있어야 합니다(localhost 만 적으면 Harbor 로 옮길 이미지와 겹칩니다).
prefix=localhost platform=linux/amd64 ctx=build/container/req
if [[ -n $local_registry ]]; then
  prefix=${local_registry%/}
  [[ $prefix =~ ^[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._-]+)+$ ]] \
    || { echo "--local 은 localhost/dev8080 처럼 경로가 있는 이름입니다: $local_registry" >&2; exit 2; }
  platform="linux/$(podman info --format '{{.Host.Arch}}')"
  ctx=build/container-local/req
fi

jar=${REQ_JAR:-}
if [[ -z $jar ]]; then
  ./gradlew -q :server:bootJar
  jar="server/build/libs/server-$version.jar"
fi
[[ -f $jar ]] || { echo "서버 jar 가 없습니다: $jar" >&2; exit 1; }

work=build/images
out=build/dist/images
rm -rf "$ctx"
mkdir -p "$ctx"
cp "$jar" "$ctx/req.jar"
cp container/req/{Containerfile,application.yml,entrypoint.sh,install.sh,backup.sh,watch.sh} "$ctx/"
cp -R container/req/fonts "$ctx/fonts"

echo "== 빌드 $prefix/req:$tag ($platform, 다른 아키텍처의 Mac 에서는 에뮬레이션이라 몇 분 걸립니다)"
podman build --platform "$platform" --no-cache --layers=false --build-arg "REQ_VERSION=$tag" -t "$prefix/req:$tag" -f "$ctx/Containerfile" "$ctx"
echo "== 빌드 $prefix/req-db:$tag"
podman build --platform "$platform" --no-cache --layers=false --build-arg "REQ_VERSION=$tag" -t "$prefix/req-db:$tag" \
  -f container/db/Containerfile container/db
if [[ -n $local_registry ]]; then
  for img in req req-db; do
    printf '%-8s %s/%s:%s  %s\n' "$img" "$prefix" "$img" "$tag" "$(podman image inspect --format '{{.Id}}' "$prefix/$img:$tag")"
  done
  exit 0
fi

rm -rf "$work" "$out"
mkdir -p "$work" "$out" "$TRIVY_CACHE"

trivy() {
  podman run --rm --security-opt label=disable -v "$TRIVY_CACHE:/root/.cache/trivy" -v "$PWD/$work:/work" \
    "$TRIVY_IMAGE" "$@"
}
fixable=0
high=0
for img in req req-db; do
  echo "== 검사 $img:$tag"
  podman save --format docker-archive -o "$work/$img-$tag.tar" "localhost/$img:$tag"
  trivy image --quiet --input "/work/$img-$tag.tar" --scanners vuln --format json -o "/work/trivy-$img-$tag.json"
  # 고칠 수 있는 것만 표로 봅니다. 있으면 종료 코드 3.
  if ! trivy image --quiet --input "/work/$img-$tag.tar" --scanners vuln --ignore-unfixed --exit-code 3 --format table; then
    fixable=1
  fi
  # HIGH, CRITICAL 은 고친 버전이 없어도 봅니다. 있으면 종료 코드 4.
  if ! trivy image --quiet --input "/work/$img-$tag.tar" --scanners vuln --severity HIGH,CRITICAL --exit-code 4 --format table; then
    high=1
  fi
  cp "$work/trivy-$img-$tag.json" "$out/"
done
trivy version >"$out/trivy-version.txt"
cat "$out/trivy-version.txt"
if ((fixable)); then
  echo "고칠 수 있는 CVE 가 있습니다 (위 표). 의존성이나 바탕 이미지를 올린 뒤 다시 빌드하세요." >&2
fi
if ((high)); then
  echo "HIGH 또는 CRITICAL CVE 가 있습니다 (위 표). 고친 버전이 없으면 그 패키지를 빼거나 바탕 이미지를 바꾸세요." >&2
fi
((fixable || high)) && exit 1

echo "== Harbor 로 옮길 파일 ($out)"
for img in req req-db; do
  gzip -c "$work/$img-$tag.tar" | split -b "$PART_SIZE" -a 2 - "$out/$img-$tag.tar.gz.part-"
  rm -f "$work/$img-$tag.tar"
done
cp scripts/push-images.sh "$out/"
chmod 0755 "$out/push-images.sh"
if command -v sha256sum >/dev/null; then sum=(sha256sum); else sum=(shasum -a 256); fi
(cd "$out" && "${sum[@]}" ./*.tar.gz.part-* push-images.sh >SHA256SUMS)
for img in req req-db; do
  printf '%-8s localhost/%s:%s  %s\n' "$img" "$img" "$tag" "$(podman image inspect --format '{{.Id}}' "localhost/$img:$tag")"
done
ls -l "$out"
