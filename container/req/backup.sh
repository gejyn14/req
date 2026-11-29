#!/bin/bash
# req 백업 (컨테이너 설치). 설치 스크립트가 /usr/local/libexec/<이름>/backup.sh 에 두고, <이름>-backup.timer 가 매일
# 02:00(한국 시간)에 <이름>-backup.service 로 돌립니다. 손으로 돌릴 때: sudo systemctl start <이름>-backup
#   <데이터 폴더>/backups/req-YYYYMMDD-HHMM.dump          데이터베이스 (pg_dump -Fc, DB 컨테이너 안에서)
#   <데이터 폴더>/backups/req-YYYYMMDD-HHMM-files.tar.gz  첨부 파일 (앱 컨테이너 안의 tar, 호스트의 gzip)
# dist/bin/backup.sh 와 같은 규칙입니다(INSTALL.md 7장): 각각 최근 14개만 남기고, 한 번에 하나만 돌고, 둘 다 다 만든 뒤에야
# 제 이름을 갖고, 첨부 파일 폴더가 맞지 않으면 아무것도 만들거나 지우지 않고 실패합니다. 파일 이름의 시각은 한국 시간입니다.
# 환경 변수 (서비스는 /etc/<이름>/install.env 에서 받습니다): REQ_NAME, REQ_DATA_DIR
set -euo pipefail

: "${REQ_NAME:?REQ_NAME 이 없습니다 (/etc/<이름>/install.env)}"
: "${REQ_DATA_DIR:?REQ_DATA_DIR 이 없습니다 (/etc/<이름>/install.env)}"
DB="$REQ_NAME-db"
APP="$REQ_NAME-app"
BACKUP_DIR="$REQ_DATA_DIR/backups"
FILES_DIR="$REQ_DATA_DIR/app/files"
KEEP=14

halt() {
  echo "백업 중단: $1" >&2
  echo "$2 백업 파일은 하나도 만들거나 지우지 않았습니다." >&2
  exit 1
}
for c in "$DB" "$APP"; do
  [[ "$(podman inspect --format '{{.State.Running}}' "$c" 2>/dev/null)" == true ]] \
    || halt "컨테이너 $c 가 돌고 있지 않습니다." "systemctl status $c 로 확인하고 시작한 뒤 다시 실행하세요."
done
command -v gzip >/dev/null || halt "gzip 을 찾을 수 없습니다." "gzip 패키지를 설치하세요."
# req 서버는 시작할 때마다 첨부 파일 폴더에 imports 폴더를 만듭니다.
[[ -d "$FILES_DIR/imports" ]] || halt "$FILES_DIR 는 첨부 파일 폴더가 아닙니다 (req 서버가 만드는 imports 폴더가 없습니다)." \
  "서버를 한 번 시작한 뒤 다시 실행하세요."
blobs="$(podman exec "$DB" psql -XAtq -d req -c 'select count(*) from blob_file' </dev/null)" \
  || halt "데이터베이스에 접속하지 못했습니다 (위 psql 메시지 참고)." "journalctl -u $DB 로 DB 를 확인하세요."
# 첨부 파일은 <폴더>/<2자>/<2자>/<sha256> 에 있습니다. DB 에 있다는데 폴더에 하나도 없으면 다른 폴더입니다.
if (( blobs > 0 )) && [[ -z "$(find -H "$FILES_DIR" -mindepth 3 -maxdepth 3 -type f -print -quit)" ]]; then
  halt "데이터베이스에는 첨부 파일이 ${blobs}개 있는데 $FILES_DIR 에는 하나도 없습니다." "데이터 폴더를 확인하세요."
fi

umask 077
mkdir -p -- "$BACKUP_DIR"
# 한 번에 하나: 손으로 돌린 백업이 예약 백업과 겹치면 뒤의 것이 멈춥니다. 잠금은 끝나거나 죽으면 풀립니다.
exec 9>>"$BACKUP_DIR/.req-backup.lock"
flock -n 9 || halt "$BACKUP_DIR 에 다른 백업이 돌고 있습니다." "그 백업이 끝난 뒤 다시 실행하세요."
stamp="$(TZ=Asia/Seoul date +%Y%m%d-%H%M)"
dump="$BACKUP_DIR/req-$stamp.dump"
files="$BACKUP_DIR/req-$stamp-files.tar.gz"

# 이 실행만의 임시 이름(600)으로 쓰고, 둘 다 다 쓴 뒤에야 함께 제 이름을 갖습니다.
dump_tmp="" files_tmp=""
trap 'rm -f -- ${dump_tmp:+"$dump_tmp"} ${files_tmp:+"$files_tmp"}' EXIT
dump_tmp="$(mktemp "$BACKUP_DIR/.req-$stamp.dump.XXXXXX")"
files_tmp="$(mktemp "$BACKUP_DIR/.req-$stamp-files.tar.gz.XXXXXX")"
podman exec "$DB" pg_dump -Fc -d req </dev/null >"$dump_tmp"
# 받는 중인 업로드의 임시 파일(.upload-*)과 가져오는 중인 엑셀(imports)은 묶지 않습니다(INSTALL.md 7장).
podman exec "$APP" tar --exclude='.upload-*' --exclude=./imports -cf - -C /var/lib/req/files . </dev/null | gzip >"$files_tmp"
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
