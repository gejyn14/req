#!/usr/bin/env bash
# build-images.sh 가 만든 이미지 파일을 Harbor 에 올립니다. 이 스크립트와 같은 폴더의 파일을 씁니다. podman 이 필요합니다.
#   ./push-images.sh <harbor>/<project> [<tag>]
# 1. SHA256SUMS 로 옮긴 파일이 온전한지 확인합니다.
# 2. 나눈 파일(req-<tag>.tar.gz.part-*)을 이어 podman load 합니다.
# 3. <harbor>/<project>/req:<tag> 와 <harbor>/<project>/req-db:<tag> 로 push 합니다.
# 먼저 Harbor 에 로그인하세요: podman login <harbor>. Harbor 가 사설 인증서를 쓰면 그 CA 를
# /etc/containers/certs.d/<harbor>/ca.crt 에 둡니다. tag 를 빼면 이 폴더에 있는 태그(하나뿐일 때)를 씁니다.
set -euo pipefail
cd "$(dirname "$0")"

dest=${1:?사용법: ./push-images.sh <harbor>/<project> [<tag>]}
dest=${dest%/}
tag=${2:-}
if [[ -z $tag ]]; then
  shopt -s nullglob
  tags=()
  for f in req-[0-9A-Za-z]*.tar.gz.part-aa; do
    [[ $f == req-db-* ]] && continue
    t=${f#req-}
    tags+=("${t%.tar.gz.part-aa}")
  done
  ((${#tags[@]} == 1)) || { echo "태그를 적으세요. 이 폴더의 태그: ${tags[*]:-없음}" >&2; exit 2; }
  tag=${tags[0]}
fi

echo "== 파일 확인 (SHA256SUMS)"
if command -v sha256sum >/dev/null; then sha256sum -c SHA256SUMS; else shasum -a 256 -c SHA256SUMS; fi

for img in req req-db; do
  parts=("$img-$tag".tar.gz.part-*)
  [[ -f ${parts[0]} ]] || { echo "$img-$tag.tar.gz.part-* 가 없습니다." >&2; exit 1; }
  echo "== $img:$tag 불러오기"
  cat "${parts[@]}" | gunzip | podman load
  echo "== $dest/$img:$tag 로 올리기"
  podman tag "localhost/$img:$tag" "$dest/$img:$tag"
  podman push "$dest/$img:$tag"
done
echo "올렸습니다: $dest/req:$tag, $dest/req-db:$tag"
echo "VM 에서: sudo podman run --rm --network none $dest/req:$tag install | sudo bash -s -- --registry $dest"
