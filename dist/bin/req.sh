#!/usr/bin/env bash
# req 서버를 시작합니다. 어느 폴더에서 불러도, 심볼릭 링크로 불러도 번들 폴더(이 파일의 상위 폴더)에서 실행됩니다.
# 설정: config/application.yml, JVM 옵션: config/jvm.options. 덧붙인 인수는 서버에 그대로 넘어갑니다.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/.."
exec runtime/bin/java @config/jvm.options -jar app/req.jar --spring.config.additional-location=file:config/ "$@"
