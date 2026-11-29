# req: 바탕 이미지의 시작 스크립트(run-postgresql)가 서버를 띄우기 직전에 매번 읽는 확장 파일입니다.
# initdb 의 기본 pg_hba.conf 는 127.0.0.1, ::1 접속을 비밀번호 없이(trust) 받습니다. pod 안의 컨테이너는 네트워크를 함께 쓰므로,
# 그대로 두면 서버 컨테이너에서 비밀번호 없이 postgres(슈퍼유저)로 붙을 수 있습니다. 그 두 줄을 비밀번호 확인(md5, 비밀번호가
# SCRAM 이면 SCRAM)으로 바꿉니다. 유닉스 소켓(local)은 이 컨테이너 안에서만 보이므로 그대로 둡니다(백업이 podman exec 로 씁니다).
# 매 시작마다 돌아 예전에 만든 데이터 폴더에도 적용됩니다.
sed -ri 's/^(host[[:space:]]+[^[:space:]]+[[:space:]]+all[[:space:]]+(127\.0\.0\.1\/32|::1\/128)[[:space:]]+)trust[[:space:]]*$/\1md5/' \
  "$PGDATA/pg_hba.conf"
