#!/bin/sh
# req 이미지의 시작점.
#   serve (기본)  서버를 시작합니다. 덧붙인 인수는 서버에 그대로 넘어갑니다.
#   install       RHEL VM 설치 스크립트를 표준 출력으로 냅니다:
#                 sudo podman run --rm --network none <harbor>/<project>/req:<tag> install | sudo bash -s -- --registry <harbor>/<project>
#   그 밖         그 명령을 그대로 실행합니다 (예: sh).
# JVM 옵션: 힙은 컨테이너가 받은 메모리의 절반입니다(MaxRAMPercentage). 바꾸려면 REQ_JAVA_OPTS 에 -Xmx6g 처럼 적습니다
# (-Xmx 가 MaxRAMPercentage 보다 우선합니다).
set -eu

cmd="${1:-serve}"
case "$cmd" in
  serve)
    if [ $# -gt 0 ]; then shift; fi
    # shellcheck disable=SC2086 # REQ_JAVA_OPTS 는 빈칸으로 나눈 JVM 옵션 여럿입니다
    exec java -XX:MaxRAMPercentage=50 -XX:+UseG1GC -Dfile.encoding=UTF-8 -Duser.timezone=Asia/Seoul ${REQ_JAVA_OPTS:-} \
      -jar /opt/req/app/req.jar \
      --spring.config.additional-location=file:/opt/req/config/application.yml,optional:file:/etc/req/application.yml \
      "$@"
    ;;
  install)
    exec cat /opt/req/install/install.sh
    ;;
  *)
    exec "$@"
    ;;
esac
