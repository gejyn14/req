#!/usr/bin/env bash
# req 백업: 데이터베이스를 pg_dump -Fc 로, 첨부 파일 폴더(req.storage.dir)를 tar.gz 로 BACKUP_DIR 에 남깁니다.
#   <BACKUP_DIR>/req-YYYYMMDD-HHMM.dump          데이터베이스
#   <BACKUP_DIR>/req-YYYYMMDD-HHMM-files.tar.gz  첨부 파일
# 각각 가장 최근 14개만 남기고 오래된 것부터 지웁니다(이 이름 형식의 파일만 지웁니다).
#
# 환경 변수
#   BACKUP_DIR       백업을 둘 폴더 (필수, 가능하면 다른 디스크)
#   PG_BIN           pg_dump 가 있는 폴더 (없으면 PATH 에서 찾음)
#   PGHOST, PGPORT, PGUSER, PGDATABASE   접속 정보 (기본 localhost, 5432, req, req)
#   PGPASSFILE       비밀번호 파일 (형식: 호스트:포트:DB:사용자:비밀번호, 권한 600). 비밀번호를 묻지 않습니다.
#   REQ_STORAGE_DIR  첨부 파일 폴더 (기본: 번들 폴더/data/files, config/application.yml 의 req.storage.dir 과 같아야 함)
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."

: "${BACKUP_DIR:?BACKUP_DIR 환경 변수에 백업 폴더를 지정하세요}"
export PGHOST="${PGHOST:-localhost}" PGPORT="${PGPORT:-5432}" PGUSER="${PGUSER:-req}" PGDATABASE="${PGDATABASE:-req}"
STORAGE_DIR="${REQ_STORAGE_DIR:-$PWD/data/files}"
PG_DUMP="${PG_BIN:+$PG_BIN/}pg_dump"
KEEP=14

mkdir -p -- "$BACKUP_DIR" "$STORAGE_DIR"
stamp="$(date +%Y%m%d-%H%M)"
dump="$BACKUP_DIR/req-$stamp.dump"
files="$BACKUP_DIR/req-$stamp-files.tar.gz"

# 다 쓴 뒤에야 제 이름을 갖습니다: 중간에 실패한 백업이 좋은 백업을 밀어내지 않습니다.
trap 'rm -f -- "$dump.partial" "$files.partial"' EXIT
"$PG_DUMP" --no-password -Fc -f "$dump.partial"
mv -f -- "$dump.partial" "$dump"
# 받는 중인 업로드의 임시 파일(.upload-*)만 빼면, 첨부 파일은 한 번 쓰이면 바뀌지 않습니다.
tar --exclude='.upload-*' -czf "$files.partial" -C "$STORAGE_DIR" .
mv -f -- "$files.partial" "$files"

# 이름이 시각 순이므로 이름 순으로 정렬해 오래된 것부터 지웁니다.
prune() {
  local n=$#
  if (( n > KEEP )); then rm -f -- "${@:1:n-KEEP}"; fi
}
shopt -s nullglob
export LC_ALL=C
prune "$BACKUP_DIR"/req-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9].dump
prune "$BACKUP_DIR"/req-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]-files.tar.gz

echo "백업 완료: $dump, $files"
