#!/bin/sh
# req-db 의 시작점. 데이터 폴더(PGDATA)가 비어 있으면 처음 한 번 만들고, PostgreSQL 을 앞에서(PID 1) 돌립니다.
#   POSTGRESQL_USER, POSTGRESQL_PASSWORD, POSTGRESQL_DATABASE   처음 만들 때의 계정과 데이터베이스. 계정은 슈퍼유저가 아닌
#                                                                데이터베이스 주인입니다. 그 뒤로는 읽지 않습니다.
# 접속
#   - 127.0.0.1, ::1 만 듣습니다(listen_addresses=localhost). 같은 pod 의 서버가 127.0.0.1 로, 비밀번호(SCRAM)로 붙습니다.
#   - 컨테이너 안의 유닉스 소켓은 비밀번호 없이 받습니다. 백업과 복원이 podman exec 로 씁니다.
# 로캘: C.UTF-8. musl 의 C.UTF-8 은 한글을 글자로 다루므로 pg_trgm 의 한글 검색이 됩니다(서버가 시작할 때 확인합니다).
# 설정을 바꾸려면: podman exec <이름>-db psql -c "ALTER SYSTEM SET shared_buffers = '2GB'" 뒤 DB 를 다시 시작합니다.
set -eu

# 첫 인수가 옵션이 아니면 그 명령을 실행합니다 (예: psql).
if [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then
  exec "$@"
fi

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  : "${POSTGRESQL_USER:?POSTGRESQL_USER 가 필요합니다}" "${POSTGRESQL_PASSWORD:?POSTGRESQL_PASSWORD 가 필요합니다}"
  : "${POSTGRESQL_DATABASE:?POSTGRESQL_DATABASE 가 필요합니다}"
  if [ "$POSTGRESQL_USER" = postgres ]; then
    echo "POSTGRESQL_USER 는 postgres 가 아닌 이름이어야 합니다." >&2
    exit 1
  fi
  echo "데이터 폴더를 새로 만듭니다: $PGDATA"
  TZ=Asia/Seoul initdb -D "$PGDATA" -U postgres -E UTF8 --locale=C.UTF-8 --data-checksums \
    --auth-local=trust --auth-host=scram-sha-256 >/dev/null
  pg_ctl -D "$PGDATA" -w -s -o "-c listen_addresses=''" start
  # 계정 이름과 비밀번호는 환경 변수에서 읽어(\getenv) 명령줄에 남기지 않습니다.
  psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres <<'SQL'
\getenv u POSTGRESQL_USER
\getenv p POSTGRESQL_PASSWORD
\getenv d POSTGRESQL_DATABASE
CREATE ROLE :"u" LOGIN PASSWORD :'p';
CREATE DATABASE :"d" OWNER :"u";
SQL
  pg_ctl -D "$PGDATA" -w -s -m fast stop
  echo "데이터 폴더를 만들었습니다."
fi

unset POSTGRESQL_PASSWORD
exec postgres -D "$PGDATA" "$@"
