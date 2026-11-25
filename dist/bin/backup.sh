#!/usr/bin/env bash
# req 백업: 데이터베이스를 pg_dump -Fc 로, 첨부 파일 폴더(req.storage.dir)를 tar.gz 로 BACKUP_DIR 에 남깁니다.
#   <BACKUP_DIR>/req-YYYYMMDD-HHMM.dump          데이터베이스
#   <BACKUP_DIR>/req-YYYYMMDD-HHMM-files.tar.gz  첨부 파일
# 각각 가장 최근 14개만 남기고 오래된 것부터 지웁니다(이 이름 형식의 파일만 지웁니다).
# 한 BACKUP_DIR 에는 한 번에 하나만 돕니다: 돌고 있는 백업이 있으면 아무것도 만들거나 지우지 않고 실패합니다.
# 백업 파일은 만든 사용자만 읽을 수 있습니다(600). 가져오기 중인 엑셀(imports 폴더)은 묶지 않습니다.
#
# 환경 변수
#   BACKUP_DIR       백업을 둘 폴더 (필수, 가능하면 다른 디스크)
#   PG_BIN           pg_dump 와 psql 이 있는 폴더 (없으면 PATH 에서 찾음)
#   PGHOST, PGPORT, PGUSER, PGDATABASE   접속 정보 (기본 localhost, 5432, req, req)
#   PGPASSFILE       비밀번호 파일 (형식: 호스트:포트:DB:사용자:비밀번호, 권한 600). 비밀번호를 묻지 않습니다.
#   REQ_STORAGE_DIR  첨부 파일 폴더 (기본: 번들 폴더/data/files, config/application.yml 의 req.storage.dir 과 같아야 함)
# 첨부 파일 폴더가 맞지 않으면(없거나, imports 폴더가 없거나, DB 에 첨부 파일이 있는데 폴더엔 하나도 없으면) 아무것도
# 만들거나 지우지 않고 실패합니다. 빈 폴더를 묶고 성공으로 끝나면 14일 뒤에는 좋은 백업이 모두 밀려나기 때문입니다.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."

: "${BACKUP_DIR:?BACKUP_DIR 환경 변수에 백업 폴더를 지정하세요}"
export PGHOST="${PGHOST:-localhost}" PGPORT="${PGPORT:-5432}" PGUSER="${PGUSER:-req}" PGDATABASE="${PGDATABASE:-req}"
STORAGE_DIR="${REQ_STORAGE_DIR:-$PWD/data/files}"
PG_DUMP="${PG_BIN:+$PG_BIN/}pg_dump"
PSQL="${PG_BIN:+$PG_BIN/}psql"
KEEP=14

# halt <이유> <할 일>: 아무것도 만들거나 지우지 않고 끝냅니다.
halt() {
  echo "백업 중단: $1" >&2
  echo "$2 백업 파일은 하나도 만들거나 지우지 않았습니다." >&2
  exit 1
}
stop() { halt "$*" "REQ_STORAGE_DIR 을 config/application.yml 의 req.storage.dir 과 같은 폴더로 지정하세요."; }
for tool in "$PSQL" "$PG_DUMP"; do
  command -v "$tool" >/dev/null || halt "$tool 을 찾을 수 없습니다." "PG_BIN 에 pg_dump 와 psql 이 있는 폴더(예: /usr/pgsql-16/bin)를 지정하세요."
done
# req 서버는 시작할 때마다 첨부 파일 폴더에 imports 폴더를 만듭니다.
[[ -d "$STORAGE_DIR" ]] || stop "첨부 파일 폴더 $STORAGE_DIR 가 없습니다."
[[ -d "$STORAGE_DIR/imports" ]] || stop "$STORAGE_DIR 는 첨부 파일 폴더가 아닙니다 (req 서버가 만드는 imports 폴더가 없습니다)."
# 첨부 파일은 <폴더>/<2자>/<2자>/<sha256> 에 있습니다. DB 에 있다는데 폴더에 하나도 없으면 다른 폴더입니다.
blobs="$("$PSQL" --no-password -XAtq -c 'select count(*) from blob_file')" \
  || halt "데이터베이스 $PGUSER@$PGHOST:$PGPORT/$PGDATABASE 에 접속하지 못했습니다 (위 psql 메시지 참고)." \
    "PGHOST, PGPORT, PGUSER, PGDATABASE 와 PGPASSFILE 의 비밀번호를 확인하세요."
if (( blobs > 0 )) && [[ -z "$(find -H "$STORAGE_DIR" -mindepth 3 -maxdepth 3 -type f -print -quit)" ]]; then
  stop "데이터베이스에는 첨부 파일이 ${blobs}개 있는데 $STORAGE_DIR 에는 하나도 없습니다."
fi

mkdir -p -- "$BACKUP_DIR"
# 한 번에 하나: 손으로 돌린 백업이 02:00 예약 백업과 겹치면 뒤의 것이 멈춥니다. 잠금은 끝나거나 죽으면 풀립니다.
# 덧붙이기(>>)로 열어 잠금 파일의 수정 시각을 바꾸지 않습니다.
exec 9>>"$BACKUP_DIR/.req-backup.lock"
flock -n 9 || halt "$BACKUP_DIR 에 다른 백업이 돌고 있습니다." "그 백업이 끝난 뒤 다시 실행하세요."
stamp="$(date +%Y%m%d-%H%M)"
dump="$BACKUP_DIR/req-$stamp.dump"
files="$BACKUP_DIR/req-$stamp-files.tar.gz"

# 이 실행만의 임시 이름(만든 사용자만 읽는 600)으로 쓰고, 둘 다 다 쓴 뒤에야 함께 제 이름을 갖습니다: 중간에
# 실패한 백업이 좋은 백업을 밀어내지 않고, 짝 없는 한쪽만 남지 않습니다.
dump_tmp="" files_tmp=""
trap 'rm -f -- ${dump_tmp:+"$dump_tmp"} ${files_tmp:+"$files_tmp"}' EXIT
dump_tmp="$(mktemp "$BACKUP_DIR/.req-$stamp.dump.XXXXXX")"
files_tmp="$(mktemp "$BACKUP_DIR/.req-$stamp-files.tar.gz.XXXXXX")"
"$PG_DUMP" --no-password -Fc -f "$dump_tmp"
# 받는 중인 업로드의 임시 파일(.upload-*)만 빼면, 첨부 파일은 한 번 쓰이면 바뀌지 않습니다. imports 는 가져오기
# 중인 엑셀이라 묶는 동안 바뀌고, 되살린 서버는 시작할 때 imports 를 새로 만듭니다.
tar --exclude='.upload-*' --exclude=./imports -czf "$files_tmp" -C "$STORAGE_DIR" .
mv -f -- "$dump_tmp" "$dump"
mv -f -- "$files_tmp" "$files"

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
