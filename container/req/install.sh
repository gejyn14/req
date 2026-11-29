#!/bin/bash
# req 설치 스크립트: RHEL 8/9 VM 에 req 서버와 PostgreSQL 을 podman 컨테이너 둘(한 pod)로 올리고 systemd 로 돌립니다.
# pod 는 VM 의 네트워크를 그대로 씁니다(호스트 네트워크). 서버는 VM 의 --port 를 듣고, DB 는 VM 의 127.0.0.1 에서만 듣습니다.
# req 이미지 안에 들어 있고, 이렇게 씁니다 (dist/docs/INSTALL.md 의 "RHEL 8 VM: Harbor 이미지로 한 줄 설치"):
#   sudo podman run --rm --network none <harbor>/<project>/req:<tag> install | sudo bash -s -- --registry <harbor>/<project>
# 새 태그의 이미지로 같은 줄을 다시 돌리면 업그레이드입니다: 먼저 백업하고, 새 이미지를 받고, 다시 시작합니다.
# 설정과 비밀번호는 그대로 둡니다. 데이터베이스는 서버가 시작할 때 저절로 마이그레이션합니다(Flyway).
# 새 DB 이미지의 PostgreSQL 메이저 판이 데이터 폴더보다 높으면 데이터를 새 판으로 옮기고(upgrade_pg), 낮으면 멈춥니다.
# 감시(watch.sh)가 5분마다 돌며 문제를 journald 와, 정했으면 메일과 웹훅으로 알립니다. 상태 보기: <이름>-status (req-status).
set -euo pipefail

IMAGE_TAG='@REQ_VERSION@' # 이 스크립트가 들어 있던 req 이미지의 태그 (--tag 의 기본값)
MIN_FREE_GB=10            # 데이터 폴더의 여유 공간이 이보다 적으면 경고합니다
HEALTH_TIMEOUT="${REQ_HEALTH_TIMEOUT:-900}" # 초. 서버가 응답할 때까지 기다리는 가장 긴 시간
# DB 의 기본 포트 (VM 의 127.0.0.1 에서만 듣습니다). 5432 가 아닌 까닭: 같은 VM 의 다른 PostgreSQL(패키지나 다른 컨테이너)이
# 흔히 5432 를 씁니다. 25432 는 IANA 에 등록되지 않았고, 흔히 쓰는 다른 PostgreSQL 포트(5433, 6432, 15432)와 겹치지 않고,
# 리눅스가 나가는 연결에 쓰는 포트(32768~60999)보다 아래라 그 연결이 이 포트를 잡는 일도 없습니다.
DEFAULT_DB_PORT=25432

usage() {
  cat <<EOF
req 설치 (RHEL 8/9, podman, systemd). root 로 실행합니다.

  sudo podman run --rm --network none <harbor>/<project>/req:<tag> install | sudo bash -s -- --registry <harbor>/<project> [옵션]

옵션
  --registry <harbor>/<project>  이미지를 받을 곳. 처음 설치 때는 꼭 적습니다. <registry>/req, <registry>/req-db 를 받습니다
  --tag <태그>                   이미지 태그 (기본: 이 스크립트가 들어 있던 이미지의 태그, $IMAGE_TAG)
  --port <포트>                  브라우저가 붙는 포트 (기본 8080). 서버가 VM 의 이 포트를 모든 주소에서 직접 듣습니다
  --db-port <포트>               DB 포트 (기본 $DEFAULT_DB_PORT). VM 의 127.0.0.1 에서만 듣습니다. 한 VM 에 둘 이상 둘 때 서로 다르게
  --data-dir <폴더>              DB, 첨부 파일, 백업을 둘 폴더 (기본 /var/lib/req). 처음 설치 뒤에는 바꿀 수 없습니다
  --proxy-ip <IP>[,<IP>...]      사내 TLS 프록시의 IP. 이 주소의 X-Forwarded-* 만 믿습니다 (INSTALL.md 6장)
  --cert <p12 파일> --cert-password <비밀번호>
                                 프록시 없이 이 서버가 HTTPS 를 직접 받습니다 (회사 인증서, PKCS12).
                                 --cert-password 를 빼면 터미널에서 묻습니다
  --no-firewall                  firewalld 에 포트를 열지 않습니다. 다시 실행해도 그대로입니다(install.env 의 REQ_FIREWALL)
  --no-pull                      이미지를 받지 않고 이 VM 에 이미 있는 것을 씁니다(podman load 로 불러온 이미지 등).
                                 없으면 아무것도 바꾸지 않고 멈춥니다. 이번 실행에만 쓰므로 다시 실행할 때도 적습니다
  --name <이름>                  한 VM 에 둘 이상 둘 때 서로 다른 이름 (기본 req). 유닛, 컨테이너, /etc/<이름> 에 씁니다.
                                 --port, --db-port 도 서로 다르게 적습니다
알림 (모두 고를 수 있습니다. 문제는 늘 journald 에 남습니다. 빈 값('')을 적으면 지웁니다)
  --alert-email <주소>[,<주소>]  문제와 복구를 메일로 받을 주소. --smtp 도 적습니다
  --smtp <호스트>[:<포트>]       메일을 넘길 사내 SMTP 릴레이 (기본 포트 25, 인증 없이). smtps://<호스트>:465 도 됩니다
  --alert-from <주소>            보내는 이 (기본 <이름>@<이 VM 의 호스트 이름>). 릴레이가 정한 도메인이 있으면 적습니다
  --alert-webhook <URL>          문제와 복구를 JSON 으로 POST 할 주소 (사내 메신저의 웹훅 등)
  -h, --help                     이 도움말

다시 실행하면(업그레이드) 적지 않은 옵션은 처음 설치 때의 값을 씁니다. 설정과 비밀번호는 바꾸지 않습니다.
DB 이미지의 PostgreSQL 메이저 판이 올라가면 데이터를 새 판으로 옮깁니다. 이전 판의 데이터 폴더는 그대로 남깁니다(되돌리기).
상태 보기와 시험 알림: req-status, req-status --test-alert (--name 을 쓰면 <이름>-status)
EOF
}

say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
warn() { printf '경고: %s\n' "$*" >&2; }
die() {
  printf '설치 중단: %s\n' "$*" >&2
  exit 1
}

# random <길이>: 영문 대소문자와 숫자로 된 비밀번호. 영문과 숫자가 모두 들어갈 때까지 다시 만듭니다.
random() {
  local s=""
  while [[ ${#s} -lt $1 || ! $s =~ [A-Za-z] || ! $s =~ [0-9] ]]; do
    s="$(head -c 512 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9')"
    s="${s:0:$1}"
  done
  printf '%s' "$s"
}

# set_env <파일> <키> [값]: 환경 변수 파일에서 그 키의 줄만 바꿉니다(값이 없으면 지웁니다). 다른 줄은 그대로 둡니다.
set_env() {
  local file=$1 key=$2 tmp
  tmp="$(mktemp "$file.XXXXXX")"
  grep -v -E "^${key}=" "$file" >"$tmp" || true
  if (($# > 2)); then printf '%s=%s\n' "$key" "$3" >>"$tmp"; fi
  chmod 0600 "$tmp"
  mv -f "$tmp" "$file"
}

# get_env <파일> <키>: 환경 변수 파일에서 그 키의 값 (없으면 빈 값)
get_env() {
  [[ -f $1 ]] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n 1
}

# 이 VM 에 브라우저가 붙을 주소: 루프백과 podman, 가상 인터페이스를 뺀 첫 IPv4
host_ip() {
  ip -4 -o addr show scope global 2>/dev/null \
    | awk '$2 !~ /^(cni|podman|veth|docker|virbr|br-)/ { sub(/\/.*/, "", $4); print $4; exit }'
}

main() {
  local name=req registry="" tag="" port="" db_port="" data_dir="" proxy_ip="" proxy_given=no cert="" cert_password=""
  local cert_password_given=no firewall="" pull=yes
  # 알림 설정 (/etc/<이름>/alert.env). *_given: 이번에 적었는지 (빈 값을 적으면 지웁니다)
  local alert_email="" alert_email_given=no smtp="" smtp_given=no alert_from="" alert_from_given=no
  local alert_webhook="" alert_webhook_given=no
  while (($#)); do
    local opt=$1 val=""
    if [[ $opt == --*=* ]]; then
      val=${opt#*=}
      opt=${opt%%=*}
      set -- "$opt" "$val" "${@:2}"
    fi
    case "$opt" in
      -h | --help) usage; exit 0 ;;
      --no-firewall) firewall=no; shift; continue ;;
      --no-pull) pull=no; shift; continue ;;
      --registry | --tag | --port | --db-port | --data-dir | --proxy-ip | --cert | --cert-password | --name | \
        --alert-email | --smtp | --alert-from | --alert-webhook)
        (($# >= 2)) || die "$opt 다음에 값을 적으세요."
        val=$2
        shift 2
        ;;
      *) usage >&2; die "모르는 옵션: $opt" ;;
    esac
    case "$opt" in
      --registry) registry=${val%/} ;;
      --tag) tag=$val ;;
      --port) port=$val ;;
      --db-port) db_port=$val ;;
      --data-dir) data_dir=${val%/} ;;
      --proxy-ip) proxy_ip=$val; proxy_given=yes ;;
      --cert) cert=$val ;;
      --cert-password) cert_password=$val; cert_password_given=yes ;;
      --name) name=$val ;;
      --alert-email) alert_email=${val// /}; alert_email_given=yes ;;
      --smtp) smtp=$val; smtp_given=yes ;;
      --alert-from) alert_from=$val; alert_from_given=yes ;;
      --alert-webhook) alert_webhook=$val; alert_webhook_given=yes ;;
    esac
  done

  step "사전 점검"
  ((EUID == 0)) || die "root 로 실행하세요: ... install | sudo bash -s -- --registry <harbor>/<project>"
  [[ $name =~ ^[a-z][a-z0-9-]{0,30}$ ]] || die "--name 은 영문 소문자로 시작하는 소문자, 숫자, - 입니다: $name"

  local etc="/etc/$name" libexec="/usr/local/libexec/$name" units=/etc/systemd/system
  # upgrade: 다시 실행. bridge: 그 설치가 예전 방식(podman 브리지 네트워크, -p 로 연 포트)이라 호스트 네트워크로 옮깁니다.
  local upgrade=no bridge=no prev_port="" prev_db_port=""
  if [[ -f $etc/install.env ]]; then
    upgrade=yes
    local saved_data_dir
    saved_data_dir="$(get_env "$etc/install.env" REQ_DATA_DIR)"
    prev_port="$(get_env "$etc/install.env" REQ_PORT)"
    prev_db_port="$(get_env "$etc/install.env" REQ_DB_PORT)"
    [[ -n $prev_db_port ]] || bridge=yes
    [[ -n $registry ]] || registry="$(get_env "$etc/install.env" REQ_REGISTRY)"
    [[ -n $port ]] || port=$prev_port
    [[ -n $db_port ]] || db_port=$prev_db_port
    [[ $proxy_given == yes ]] || proxy_ip="$(get_env "$etc/install.env" REQ_PROXY_IP)"
    [[ -n $firewall ]] || firewall="$(get_env "$etc/install.env" REQ_FIREWALL)"
    if [[ -n $data_dir && $data_dir != "$saved_data_dir" ]]; then
      die "데이터 폴더는 처음 설치 때의 $saved_data_dir 입니다. 옮기려면 INSTALL.md 를 보고 손으로 옮기세요."
    fi
    data_dir=$saved_data_dir
  fi
  if [[ -f $etc/alert.env ]]; then
    [[ $alert_email_given == yes ]] || alert_email="$(get_env "$etc/alert.env" REQ_ALERT_EMAIL)"
    [[ $smtp_given == yes ]] || smtp="$(get_env "$etc/alert.env" REQ_ALERT_SMTP)"
    [[ $alert_from_given == yes ]] || alert_from="$(get_env "$etc/alert.env" REQ_ALERT_FROM)"
    [[ $alert_webhook_given == yes ]] || alert_webhook="$(get_env "$etc/alert.env" REQ_ALERT_WEBHOOK)"
  fi
  tag=${tag:-$IMAGE_TAG}
  port=${port:-8080}
  db_port=${db_port:-$DEFAULT_DB_PORT}
  firewall=${firewall:-yes}
  data_dir=${data_dir:-/var/lib/$name}

  [[ -n $registry ]] || die "--registry <harbor>/<project> 를 적으세요 (예: --registry harbor.example/req)."
  [[ $registry =~ ^[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._-]+)*$ ]] || die "--registry 가 올바르지 않습니다: $registry"
  [[ $tag =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "--tag 가 올바르지 않습니다: $tag"
  [[ $port =~ ^[0-9]{1,5}$ ]] && ((port >= 1 && port <= 65535)) || die "--port 는 1~65535 입니다: $port"
  [[ $db_port =~ ^[0-9]{1,5}$ ]] && ((db_port >= 1024 && db_port <= 65535)) || die "--db-port 는 1024~65535 입니다: $db_port"
  ((db_port != port)) || die "--port 와 --db-port 가 같습니다($port). 다른 포트를 적으세요."
  [[ $data_dir =~ ^/[A-Za-z0-9._/-]+$ && $data_dir != / ]] || die "--data-dir 은 / 가 아닌 절대 경로입니다(영문, 숫자, . _ - /): $data_dir"
  local ip
  local -a ips=()
  [[ -z $proxy_ip ]] || IFS=, read -r -a ips <<<"$proxy_ip"
  for ip in "${ips[@]}"; do
    [[ $ip =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "--proxy-ip 는 IPv4 주소를 쉼표로 나눠 적습니다: $proxy_ip"
  done
  local addr_re='^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$' one
  local -a emails=()
  [[ -z $alert_email ]] || IFS=, read -r -a emails <<<"$alert_email"
  for one in "${emails[@]}"; do
    [[ $one =~ $addr_re ]] || die "--alert-email 은 메일 주소를 쉼표로 나눠 적습니다: $alert_email"
  done
  [[ -z $alert_from || $alert_from =~ $addr_re ]] || die "--alert-from 이 메일 주소가 아닙니다: $alert_from"
  [[ -z $smtp || $smtp =~ ^(smtps?://)?[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]] \
    || die "--smtp 는 <호스트>[:<포트>] 입니다 (예: smtp.example:25, smtps://smtp.example:465): $smtp"
  [[ -z $alert_email || -n $smtp ]] || die "메일로 알리려면 --smtp <사내 SMTP 릴레이> 도 적으세요."
  [[ -z $alert_webhook || $alert_webhook =~ ^https?://[^[:space:]]+$ ]] || die "--alert-webhook 은 http(s):// 로 시작하는 주소입니다."
  [[ -z $smtp || -n $alert_email ]] || warn "--smtp 를 적었지만 받을 주소(--alert-email)가 없어 메일은 보내지 않습니다."
  if [[ -n $cert ]]; then
    [[ -f $cert ]] || die "인증서 파일이 없습니다: $cert"
    if [[ $cert_password_given == no ]]; then
      [[ -r /dev/tty ]] || die "--cert-password 를 적으세요."
      read -r -s -p "인증서($cert) 비밀번호: " cert_password </dev/tty
      echo
    fi
    [[ $cert_password != *$'\n'* ]] || die "인증서 비밀번호에 줄바꿈은 쓸 수 없습니다."
  fi

  # OS: RHEL 8/9 과 같은 계열(Rocky, AlmaLinux 등)에서 시험한 구성입니다. 다른 OS 는 경고만 하고 진행합니다.
  local os_id="" os_ver="" os_name=""
  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    os_id="$(. /etc/os-release && echo "${ID:-}")"
    os_ver="$(. /etc/os-release && echo "${VERSION_ID:-}")"
    os_name="$(. /etc/os-release && echo "${PRETTY_NAME:-}")"
  fi
  local os_major=${os_ver%%.*}
  case "$os_id" in
    rhel | rocky | almalinux | centos | ol)
      [[ $os_major == 8 || $os_major == 9 ]] || warn "RHEL 8/9 이 아닙니다($os_name). 그대로 진행합니다."
      ;;
    *) warn "RHEL 8/9 계열이 아닙니다($os_name). 그대로 진행합니다." ;;
  esac
  say "OS: ${os_name:-알 수 없음}"

  local podman
  podman="$(command -v podman || true)"
  if [[ -z $podman ]]; then
    if [[ $os_major == 8 ]]; then
      die "podman 이 없습니다. 사내 저장소(RHEL AppStream)에서 설치하세요: sudo dnf module install -y container-tools"
    fi
    die "podman 이 없습니다. 사내 저장소(RHEL AppStream)에서 설치하세요: sudo dnf install -y container-tools"
  fi
  local pv
  pv="$("$podman" version --format '{{.Client.Version}}' 2>/dev/null || "$podman" --version | awk '{print $NF}')"
  local pmaj=${pv%%.*} pmin=${pv#*.}
  pmin=${pmin%%.*}
  [[ $pmaj =~ ^[0-9]+$ && $pmin =~ ^[0-9]+$ ]] || die "podman 버전을 읽지 못했습니다: $pv"
  ((pmaj >= 4)) || die "podman $pv 은 너무 오래되었습니다. 4.4 이상으로 올리세요 (RHEL 8.8 이상의 container-tools)."
  ((pmaj > 4 || pmin >= 4)) || warn "podman $pv: 4.4 이상(RHEL 8.8 이상)에서 시험한 구성입니다."
  say "podman: $pv"
  [[ -d /run/systemd/system ]] || die "systemd 로 부팅한 시스템이 아닙니다."
  local tool
  for tool in curl gzip flock ip logger; do
    command -v "$tool" >/dev/null || die "$tool 이 없습니다. 사내 저장소에서 설치하세요."
  done

  if [[ $bridge == yes ]]; then
    say "네트워크: 지금 설치는 podman 브리지 네트워크입니다. pod 를 호스트 네트워크로 다시 만듭니다(설정, 비밀번호, 데이터는 그대로)."
    # 예전 안내대로 이 VM 의 프록시를 podman 게이트웨이(보통 10.88.0.1)로 적었으면 127.0.0.1 로 바꿉니다.
    # 호스트 네트워크에서는 이 VM 의 프록시가 127.0.0.1 로 보입니다.
    if [[ $proxy_given == no && ${#ips[@]} -gt 0 ]]; then
      local gateways
      gateways=" $("$podman" network inspect podman --format '{{range .Subnets}}{{.Gateway}} {{end}}' 2>/dev/null || true) "
      local -a kept=()
      for ip in "${ips[@]}"; do
        [[ $gateways == *" $ip "* ]] && ip=127.0.0.1
        [[ " ${kept[*]} " == *" $ip "* ]] || kept+=("$ip")
      done
      local joined
      joined="$(IFS=,; printf '%s' "${kept[*]}")"
      if [[ $joined != "$proxy_ip" ]]; then
        say "프록시 IP: $proxy_ip -> $joined (이 VM 의 프록시는 이제 127.0.0.1 로 보입니다)"
        proxy_ip=$joined
        ips=("${kept[@]}")
      fi
    fi
  fi
  local proxy_regex=""
  for ip in "${ips[@]}"; do proxy_regex+="${proxy_regex:+|}${ip//./\\.}"; done

  local app_image="$registry/req:$tag" db_image="$registry/req-db:$tag"
  local image
  for image in "$app_image" "$db_image"; do
    if [[ $pull == no ]]; then
      say "이미지 (받지 않음, --no-pull): $image"
      "$podman" image exists "$image" \
        || die "$image 가 이 VM 에 없습니다(--no-pull 은 받지 않습니다). 불러왔는지(sudo podman load), 주소와 태그가 맞는지 sudo podman images 로 확인하세요."
      continue
    fi
    say "이미지 받기: $image"
    "$podman" pull -q "$image" </dev/null >/dev/null \
      || die "$image 를 받지 못했습니다. Harbor 에 로그인했는지(sudo podman login ${registry%%/*}), 주소와 태그가 맞는지 확인하세요."
  done
  if [[ -n $cert ]]; then
    say "인증서 확인: $cert"
    # 서버 이미지의 keytool 로 열어 봅니다. 비밀번호는 명령줄(ps)에 남지 않게 환경 변수로 넘깁니다.
    # root 로 엽니다: 원본이 root 만 읽는 0600 이어도 됩니다. 서버는 설치가 0640 으로 복사한 것을 gid 0 으로 읽습니다.
    P="$cert_password" "$podman" run --rm --network none --security-opt label=disable --user 0 -e P -v "$(readlink -f "$cert"):/tmp/c.p12:ro" \
      --entrypoint keytool "$app_image" -list -keystore /tmp/c.p12 -storetype PKCS12 -storepass:env P </dev/null >/dev/null \
      || die "인증서를 열지 못했습니다. PKCS12(.p12) 파일과 비밀번호를 확인하세요."
  fi

  # PostgreSQL 메이저 판: DB 이미지의 판과 데이터 폴더(pg/PG_VERSION)의 판. 같으면 그대로 쓰고, 이미지가 높으면 아래
  # "PostgreSQL 판 올리기" 단계에서 데이터를 옮기고(upgrade_pg), 낮으면 아무것도 바꾸지 않고 멈춥니다.
  local pg_new pg_cur="" pg_old_image=""
  pg_new="$(pg_major "$db_image")" || die "DB 이미지($db_image)의 PostgreSQL 판을 읽지 못했습니다."
  finish_pg_switch "$data_dir"
  [[ ! -s $data_dir/pg/PG_VERSION ]] || pg_cur="$(tr -dc 0-9 <"$data_dir/pg/PG_VERSION")"
  if [[ -n $pg_cur ]] && ((pg_cur > pg_new)); then
    die "데이터 폴더($data_dir/pg)는 PostgreSQL $pg_cur 인데 DB 이미지($db_image)는 $pg_new 입니다. 낮은 판으로는 옮길 수 없어 아무것도 바꾸지 않았습니다. 이전 판으로 되돌리려면 INSTALL.md 의 \"PostgreSQL 판 올리기\"를 보세요."
  elif [[ -n $pg_cur ]] && ((pg_cur < pg_new)); then
    [[ $upgrade == yes ]] || die "$etc/install.env 가 없는데 $data_dir/pg 에 PostgreSQL $pg_cur 데이터가 있습니다. 판을 올릴 수 없어 아무것도 바꾸지 않았습니다."
    # 이전 판의 데이터는 그 판의 이미지로 덤프합니다: 지금 DB 가 쓰는 이미지 (install.env 의 이미지 주소와 태그)
    pg_old_image="$(get_env "$etc/install.env" REQ_REGISTRY)/req-db:$(get_env "$etc/install.env" REQ_TAG)"
    "$podman" image exists "$pg_old_image" || { [[ $pull == yes ]] && "$podman" pull -q "$pg_old_image" </dev/null >/dev/null; } \
      || die "지금 DB 이미지($pg_old_image)가 이 VM 에도 Harbor 에도 없어(--no-pull 이면 이 VM 만 봅니다) PostgreSQL $pg_cur 데이터를 덤프할 수 없습니다. 아무것도 바꾸지 않았습니다."
    [[ "$(pg_major "$pg_old_image" || true)" == "$pg_cur" ]] \
      || die "지금 DB 이미지($pg_old_image)의 판이 데이터 폴더(PostgreSQL $pg_cur)와 다릅니다. 아무것도 바꾸지 않았습니다."
    [[ ! -e $data_dir/pg-$pg_cur.old ]] \
      || die "$data_dir/pg-$pg_cur.old 가 이미 있습니다(전에 판을 올리고 남긴 이전 판). 되돌릴 일이 없으면 지우거나 다른 곳으로 옮긴 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다."
    # 덤프와 새 데이터 폴더를 둘 자리: 지금 데이터 폴더의 두 배와 1GB
    local pg_kb pg_free_kb pg_need_kb
    pg_kb="$(du -sk "$data_dir/pg" | awk '{ print $1 }')"
    pg_free_kb="$(df -Pk "$data_dir" | awk 'NR == 2 { print $4 }')"
    pg_need_kb=$((2 * pg_kb + 1024 * 1024))
    ((pg_free_kb >= pg_need_kb)) \
      || die "PostgreSQL 판을 올리려면 $data_dir 에 $((pg_need_kb / 1024 / 1024 + 1))GB 가 비어 있어야 합니다(지금 $((pg_free_kb / 1024 / 1024))GB). 아무것도 바꾸지 않았습니다."
    say "PostgreSQL: $pg_cur -> $pg_new (데이터를 새 판으로 옮기고, 이전 판은 $data_dir/pg-$pg_cur.old 로 남깁니다)"
  else
    say "PostgreSQL: $pg_new"
  fi

  # 다시 실행할 때 같은 포트는 이 설치가 쓰고 있으므로 보지 않습니다. 브리지에서 옮길 때 DB 포트는 처음으로 VM 에 엽니다.
  if ! [[ $upgrade == yes && $port == "$prev_port" ]] && port_in_use "$port"; then
    die "포트 $port 를 이미 다른 프로그램이 쓰고 있습니다. --port 로 다른 포트를 고르세요."
  fi
  if ! [[ $db_port == "$prev_db_port" ]] && port_in_use "$db_port"; then
    die "DB 포트 $db_port 를 이미 다른 프로그램이 쓰고 있습니다. --db-port 로 다른 포트를 고르세요."
  fi
  say "포트: 서버 $port (VM 의 모든 주소), DB 127.0.0.1:$db_port (VM 안에서만)"
  local probe=$data_dir
  while [[ ! -d $probe ]]; do probe="$(dirname "$probe")"; done
  local free_kb
  free_kb="$(df -Pk "$probe" | awk 'NR == 2 { print $4 }')"
  say "데이터 폴더 $data_dir 의 여유 공간: $((free_kb / 1024 / 1024))GB"
  ((free_kb >= MIN_FREE_GB * 1024 * 1024)) \
    || warn "여유 공간이 ${MIN_FREE_GB}GB 보다 적습니다. 첨부 파일과 백업(최근 14개)이 쌓일 만큼 디스크를 늘리세요."
  local selinux=off
  if command -v getenforce >/dev/null && [[ "$(getenforce)" == Enforcing ]]; then selinux=on; fi
  say "SELinux: $(command -v getenforce >/dev/null && getenforce || echo 없음)"

  local selinux_level
  selinux_level="$(get_env "$etc/install.env" REQ_SELINUX_LEVEL)"
  if [[ -z $selinux_level ]]; then
    # :Z 로 붙인 볼륨의 라벨. 시작할 때마다 새로 뽑으면 그때마다 모든 파일의 라벨을 다시 붙이므로 하나로 고정합니다.
    local c1=$((RANDOM % 1024)) c2=$((RANDOM % 1024))
    while ((c1 == c2)); do c2=$((RANDOM % 1024)); done
    ((c1 < c2)) || { local t=$c1; c1=$c2; c2=$t; }
    selinux_level="s0:c$c1,c$c2"
  fi

  ON_EXIT_PODMAN=$podman ON_EXIT_NAME=$name
  trap on_exit EXIT
  # 설치하는 동안(서버와 DB 를 멈췄다 다시 시작합니다) 감시가 서버와 DB 를 알리지 않게 합니다. 끝나거나 멈추면 on_exit 가 지웁니다.
  # 이 스크립트의 PID 를 적어 둡니다. 스크립트가 끊겨(kill, 창을 닫음) 표시만 남으면 감시는 그 표시를 무시합니다.
  install -d -m 0700 "/run/$name-watch"
  printf '%s\n' "$$" >"/run/$name-watch/maintenance"
  if [[ $upgrade == yes ]]; then
    step "업그레이드 전 백업"
    if systemctl is-active --quiet "$name-app.service" && systemctl is-active --quiet "$name-db.service"; then
      systemctl start "$name-backup.service" \
        || die "백업이 실패해 업그레이드를 멈췄습니다. 아무것도 바꾸지 않았습니다. journalctl -u $name-backup 을 보세요."
      journalctl -u "$name-backup.service" -n 20 -o cat --no-pager 2>/dev/null | grep '^백업 완료' | tail -n 1 || true
    else
      warn "서버가 돌고 있지 않아 백업을 건너뜁니다."
    fi
  fi

  if [[ -n $pg_old_image ]]; then
    step "PostgreSQL 판 올리기: $pg_cur -> $pg_new"
    upgrade_pg "$pg_cur" "$pg_new" "$pg_old_image"
  else
    # 끝내지 못한 판 올리기의 남은 것 (지금 데이터 폴더가 쓰는 판과 이미지의 판이 같으니 쓰지 않습니다)
    rm -rf -- "$data_dir/pg-upgrade"
    local leftover
    for leftover in "$data_dir"/pg-*.new; do
      if [[ -d $leftover ]]; then rm -rf -- "$leftover"; fi
    done
  fi

  step "설정과 데이터 폴더"
  install -d -m 0700 -o root -g root "$etc" "$data_dir" "$data_dir/backups" "$libexec"
  # 컨테이너 사용자: PostgreSQL 은 uid 70, req 서버는 uid 185 (gid 0)
  install -d -m 0700 -o 70 -g 70 "$data_dir/pg"
  install -d -m 0770 -o 185 -g 0 "$data_dir/app"
  umask 077

  local admin_password="" first_secrets=no
  if [[ ! -f $etc/app.env ]]; then
    first_secrets=yes
    local db_password
    db_password="$(random 32)"
    admin_password="$(random 16)"
    cat >"$etc/db.env" <<EOF
# req 의 PostgreSQL 컨테이너 환경 변수 (root 만 읽음). 비밀번호를 바꾸면 app.env 의 REQ_DB_PASSWORD 도 같게 바꿉니다.
POSTGRESQL_USER=req
POSTGRESQL_DATABASE=req
POSTGRESQL_PASSWORD=$db_password
EOF
    cat >"$etc/app.env" <<EOF
# req 서버 컨테이너의 환경 변수 (root 만 읽음). 바꾼 뒤: sudo systemctl restart $name-app
# 설치 스크립트는 다시 실행될 때 자기가 정하는 줄(프록시 IP, 인증서)만 바꾸고 나머지는 그대로 둡니다.
REQ_DB_PASSWORD=$db_password
# 빈 데이터베이스로 처음 시작할 때 만드는 관리자 admin 의 비밀번호. 첫 로그인 때 바꿉니다. 그 뒤에는 쓰이지 않습니다.
REQ_BOOTSTRAP_ADMINPASSWORD=$admin_password
# JVM 옵션. 힙은 기본으로 VM 메모리의 절반입니다. 예: REQ_JAVA_OPTS=-Xmx6g
EOF
    printf '%s\n' "$admin_password" >"$etc/admin-initial-password"
  fi
  [[ -f $etc/admin-initial-password ]] && admin_password="$(cat "$etc/admin-initial-password")"
  chmod 0600 "$etc/db.env" "$etc/app.env"
  [[ -f $etc/admin-initial-password ]] && chmod 0600 "$etc/admin-initial-password"

  # 설치 스크립트가 정하는 값: 프록시 IP, 인증서. 나머지 줄은 건드리지 않습니다.
  if [[ -n $proxy_regex ]]; then
    set_env "$etc/app.env" SERVER_TOMCAT_REMOTEIP_INTERNALPROXIES "$proxy_regex"
  else
    set_env "$etc/app.env" SERVER_TOMCAT_REMOTEIP_INTERNALPROXIES
  fi
  local https
  https="$(get_env "$etc/install.env" REQ_HTTPS)"
  https=${https:-no}
  if [[ -n $cert ]]; then
    install -m 0640 -o root -g root "$cert" "$etc/company.p12"
    set_env "$etc/app.env" SERVER_SSL_BUNDLE company
    set_env "$etc/app.env" SPRING_SSL_BUNDLE_JKS_COMPANY_KEYSTORE_LOCATION file:/etc/req/company.p12
    set_env "$etc/app.env" SPRING_SSL_BUNDLE_JKS_COMPANY_KEYSTORE_TYPE PKCS12
    set_env "$etc/app.env" SPRING_SSL_BUNDLE_JKS_COMPANY_KEYSTORE_PASSWORD "$cert_password"
    https=yes
  fi
  if [[ ! -f $etc/application.yml ]]; then
    cat >"$etc/application.yml" <<EOF
# req 사이트 설정. 이미지의 기본 설정(/opt/req/config/application.yml)보다 우선합니다. 바꾼 뒤: sudo systemctl restart $name-app
# 키와 뜻은 INSTALL.md 4장과 같습니다. 경로는 컨테이너 안의 경로이고, 비밀번호는 여기가 아니라 $etc/app.env 에 있습니다.
# 프록시 IP 와 인증서는 설치 스크립트의 --proxy-ip, --cert 로 정합니다(app.env 에 들어가 이 파일보다 우선합니다).
# 예:
# req:
#   attachments:
#     max-size: 200MB     # 사내 프록시의 요청 본문 한도도 이 값 이상으로 (INSTALL.md 6장)
#   mcp:
#     enabled: false      # AI 연결 (MCP) 을 서버 전체에서 끕니다
EOF
  fi
  chmod 0640 "$etc/application.yml"
  [[ -f $etc/company.p12 ]] && chmod 0640 "$etc/company.p12"

  cat >"$etc/install.env" <<EOF
# req 설치 설정. 설치 스크립트가 다시 실행될 때(업그레이드) 읽고, 백업 서비스도 읽습니다. 손으로 고치지 않습니다.
REQ_NAME=$name
REQ_REGISTRY=$registry
REQ_TAG=$tag
REQ_PORT=$port
REQ_DB_PORT=$db_port
REQ_DATA_DIR=$data_dir
REQ_PROXY_IP=$proxy_ip
REQ_FIREWALL=$firewall
REQ_HTTPS=$https
REQ_SELINUX_LEVEL=$selinux_level
EOF
  chmod 0600 "$etc/install.env"

  cat >"$etc/alert.env" <<EOF
# req 알림 설정. 감시(<이름>-watch)가 읽고, 설치 스크립트가 다시 실행될 때 읽습니다. 바꿀 때는 설치 스크립트를 옵션과 함께
# 다시 실행합니다(--alert-email, --smtp, --alert-from, --alert-webhook). 웹훅 주소에 토큰이 있을 수 있어 root 만 읽습니다.
REQ_ALERT_EMAIL=$alert_email
REQ_ALERT_SMTP=$smtp
REQ_ALERT_FROM=$alert_from
REQ_ALERT_WEBHOOK=$alert_webhook
EOF
  chmod 0600 "$etc/alert.env"

  local script
  for script in backup.sh watch.sh; do
    "$podman" run --rm --network none --entrypoint cat "$app_image" "/opt/req/install/$script" </dev/null >"$libexec/$script.new"
    chmod 0755 "$libexec/$script.new"
    mv -f "$libexec/$script.new" "$libexec/$script"
  done
  umask 022
  # 운영자가 VM 에서 쓰는 상태 보기. sudo 의 PATH(secure_path)에 /usr/local/bin 이 없어도 되도록 스스로 sudo 로 다시 돕니다.
  cat >"/usr/local/bin/$name-status.new" <<EOF
#!/bin/bash
# req ($name) 상태 보기와 시험 알림. 설치 스크립트가 만든 파일입니다(다시 실행하면 새로 씁니다).
#   $name-status                지금 상태 (서버, DB, 디스크, 백업, 인증서, 열린 문제, 알림 설정)
#   $name-status --test-alert   시험 알림을 journald, 메일, 웹훅으로 보냅니다
if ((EUID != 0)); then exec sudo "\$0" "\$@"; fi
REQ_NAME=$name exec $libexec/watch.sh status "\$@"
EOF
  chmod 0755 "/usr/local/bin/$name-status.new"
  mv -f "/usr/local/bin/$name-status.new" "/usr/local/bin/$name-status"
  say "설정: $etc (application.yml, app.env, db.env)"
  say "데이터: $data_dir (pg, app, backups)"

  step "systemd 유닛"
  local cert_volume=""
  [[ -f $etc/company.p12 && $https == yes ]] && cert_volume="-v $etc/company.p12:/etc/req/company.p12:ro,Z"
  # 서버는 root 가 아니라(uid 185) 1024 아래 포트(443 등)를 열 권한이 없습니다. podman 의 기본 권한 목록에 NET_BIND_SERVICE 가
  # 있어도 root 가 아닌 사용자에게는 주지 않으므로, 그때만 그 하나를 더합니다.
  local bind_cap=""
  ((port < 1024)) && bind_cap="--cap-add NET_BIND_SERVICE"
  # 백업 시각: 매일 02:00 한국 시간을 이 VM 의 시간대로 바꿔 적습니다. 03:00 에는 서버가 쓰지 않는 첨부 파일을 지웁니다.
  local backup_at
  backup_at="$(date -d 'TZ="Asia/Seoul" 02:00' +%H:%M)"

  cat >"$units/$name-pod.service" <<EOF
# req ($name) pod. 설치 스크립트가 만든 파일입니다(다시 실행하면 새로 씁니다).
# pod 는 이 VM 의 네트워크를 그대로 씁니다(--network host). 컨테이너 IP 도, podman 이 만드는 방화벽 규칙도 없습니다.
# 서버는 VM 의 포트 $port 를 모든 주소에서 듣고, DB 는 VM 의 127.0.0.1:$db_port 에서만 듣습니다.
[Unit]
Description=req ($name) pod
Wants=network-online.target
After=network-online.target
RequiresMountsFor=%t/containers
Wants=$name-db.service $name-app.service
Before=$name-db.service $name-app.service

[Service]
Environment=PODMAN_SYSTEMD_UNIT=%n
Restart=on-failure
TimeoutStopSec=70
ExecStartPre=/bin/rm -f %t/$name-pod.pid %t/$name-pod.pod-id
ExecStartPre=$podman pod create --infra-conmon-pidfile %t/$name-pod.pid --pod-id-file %t/$name-pod.pod-id --replace --name $name --infra-name $name-infra --network host --security-opt label=level:$selinux_level
ExecStart=$podman pod start --pod-id-file %t/$name-pod.pod-id
ExecStop=$podman pod stop --ignore --pod-id-file %t/$name-pod.pod-id -t 10
ExecStopPost=$podman pod rm --ignore -f --pod-id-file %t/$name-pod.pod-id
PIDFile=%t/$name-pod.pid
Type=forking

[Install]
WantedBy=multi-user.target
EOF

  cat >"$units/$name-db.service" <<EOF
# req ($name) PostgreSQL $pg_new. 설치 스크립트가 만든 파일입니다(다시 실행하면 새로 씁니다).
[Unit]
Description=req ($name) PostgreSQL $pg_new
BindsTo=$name-pod.service
After=$name-pod.service
RequiresMountsFor=$data_dir

[Service]
Environment=PODMAN_SYSTEMD_UNIT=%n
Restart=on-failure
RestartSec=10
TimeoutStartSec=600
TimeoutStopSec=90
ExecStartPre=/bin/rm -f %t/%n.ctr-id
# VM 의 127.0.0.1:$db_port 에서만 듣습니다(비밀번호 SCRAM). PGPORT: podman exec 로 돌리는 psql, pg_dump 도 이 포트를 씁니다.
ExecStart=$podman run --cidfile=%t/%n.ctr-id --cgroups=no-conmon --rm --pod-id-file %t/$name-pod.pod-id --sdnotify=conmon --replace -d --name $name-db --log-driver journald --env-file $etc/db.env -e PGPORT=$db_port -v $data_dir/pg:/var/lib/postgresql/data:Z $db_image -c listen_addresses=127.0.0.1 -c port=$db_port
ExecStop=$podman stop --ignore -t 60 --cidfile=%t/%n.ctr-id
ExecStopPost=$podman rm -f --ignore -t 10 --cidfile=%t/%n.ctr-id
Type=notify
NotifyAccess=all

[Install]
WantedBy=multi-user.target
EOF

  cat >"$units/$name-app.service" <<EOF
# req ($name) 서버. 설치 스크립트가 만든 파일입니다(다시 실행하면 새로 씁니다). 로그: journalctl -u $name-app
[Unit]
Description=req ($name) server
BindsTo=$name-pod.service
Requires=$name-db.service
After=$name-pod.service $name-db.service
RequiresMountsFor=$data_dir

[Service]
Environment=PODMAN_SYSTEMD_UNIT=%n
Restart=on-failure
RestartSec=10
TimeoutStartSec=900
TimeoutStopSec=90
# 중지(SIGTERM) 때 Java 는 143 으로 끝납니다
SuccessExitStatus=143
ExecStartPre=/bin/rm -f %t/%n.ctr-id
# DB 가 접속을 받을 때까지 기다립니다 (처음 시작은 initdb 로 더 걸립니다)
ExecStartPre=$podman exec $name-db sh -c 'for i in \$\$(seq 600); do pg_isready -q -h 127.0.0.1 -p $db_port && exit 0; sleep 1; done; exit 1'
# 서버는 VM 의 포트 $port 를 직접 듣고(SERVER_PORT), DB 에는 127.0.0.1:$db_port 로 붙습니다. 둘 다 설치 스크립트가 정합니다.
ExecStart=$podman run --cidfile=%t/%n.ctr-id --cgroups=no-conmon --rm --pod-id-file %t/$name-pod.pod-id --sdnotify=conmon --replace -d --name $name-app --log-driver journald --env-file $etc/app.env -e SERVER_PORT=$port -e SPRING_DATASOURCE_URL=jdbc:postgresql://127.0.0.1:$db_port/req $bind_cap -v $data_dir/app:/var/lib/req:Z -v $etc/application.yml:/etc/req/application.yml:ro,Z $cert_volume $app_image
ExecStop=$podman stop --ignore -t 60 --cidfile=%t/%n.ctr-id
ExecStopPost=$podman rm -f --ignore -t 10 --cidfile=%t/%n.ctr-id
Type=notify
NotifyAccess=all

[Install]
WantedBy=multi-user.target
EOF

  cat >"$units/$name-backup.service" <<EOF
# req ($name) 백업: DB 와 첨부 파일을 $data_dir/backups 에 (각각 최근 14개). 설치 스크립트가 만든 파일입니다.
[Unit]
Description=req ($name) backup
After=$name-app.service $name-db.service

[Service]
Type=oneshot
EnvironmentFile=$etc/install.env
ExecStart=$libexec/backup.sh
EOF

  cat >"$units/$name-watch.service" <<EOF
# req ($name) 감시: 서버, DB, 디스크, 백업, 인증서, 유닛을 보고 상태가 바뀌면 알립니다. 설치 스크립트가 만든 파일입니다.
# 알림은 journald(태그 $name-watch, 문제는 err/warning)와 $etc/alert.env 의 메일, 웹훅입니다. 상태 보기: $name-status
[Unit]
Description=req ($name) watch
# 손으로 여러 번 이어 돌려도(systemctl start $name-watch) 막지 않습니다
StartLimitIntervalSec=0

[Service]
Type=oneshot
Environment=REQ_NAME=$name
ExecStart=$libexec/watch.sh check
TimeoutStartSec=4min
# 5분마다 도는 동안의 Started/Finished 같은 info 줄은 남기지 않습니다. 알림(notice, warning, err)은 남기고, 스크립트의
# 오류 출력도 warning 으로 남깁니다.
LogLevelMax=notice
SyslogLevel=warning
EOF

  cat >"$units/$name-watch.timer" <<EOF
# req ($name) 감시를 5분마다. 설치 스크립트가 만든 파일입니다.
[Unit]
Description=req ($name) watch every 5 minutes

[Timer]
OnCalendar=*:0/5
AccuracySec=30s

[Install]
WantedBy=timers.target
EOF

  cat >"$units/$name-backup.timer" <<EOF
# req ($name) 매일 백업: 02:00 한국 시간 (이 VM 의 시간대로 $backup_at). 설치 스크립트가 만든 파일입니다.
[Unit]
Description=req ($name) daily backup

[Timer]
OnCalendar=*-*-* $backup_at:00

[Install]
WantedBy=timers.target
EOF
  chmod 0644 "$units/$name-"{pod,db,app,backup,watch}.service "$units/$name-backup.timer" "$units/$name-watch.timer"
  systemctl daemon-reload
  systemctl enable -q "$name-pod.service" "$name-db.service" "$name-app.service" "$name-backup.timer" "$name-watch.timer"
  say "유닛: $name-pod, $name-db, $name-app, $name-backup.timer, $name-watch.timer"

  # 서버가 VM 의 포트를 직접 들으므로 firewalld 의 규칙(zone, rich rule)이 그 포트에 그대로 걸립니다.
  if [[ $firewall == no ]] && systemctl is-active --quiet firewalld 2>/dev/null; then
    step "firewalld"
    say "--no-firewall: 포트 $port/tcp 를 열지 않았습니다. 사용자나 프록시가 붙을 수 있게 직접 여세요 (INSTALL.md 6장)."
  elif systemctl is-active --quiet firewalld 2>/dev/null; then
    step "firewalld"
    if [[ -n $prev_port && $prev_port != "$port" ]]; then
      firewall-cmd -q --remove-port="$prev_port/tcp" || true
      firewall-cmd -q --permanent --remove-port="$prev_port/tcp" || true
    fi
    firewall-cmd -q --add-port="$port/tcp"
    firewall-cmd -q --permanent --add-port="$port/tcp"
    say "포트 $port/tcp 를 열었습니다 (지금과 재부팅 뒤 모두)."
  fi

  step "시작"
  systemctl stop "$name-app.service" "$name-db.service" "$name-pod.service" 2>/dev/null || true
  systemctl start "$name-pod.service" "$name-db.service"
  systemctl start --no-block "$name-app.service"
  systemctl start "$name-backup.timer"

  local scheme=http
  [[ $https == yes ]] && scheme=https
  local url="$scheme://127.0.0.1:$port/actuator/health" waited=0 code=""
  say "서버가 응답하기를 기다립니다 ($url, 처음 시작은 1~2분, 길면 ${HEALTH_TIMEOUT}초)"
  while :; do
    code="$(curl -ks -o /dev/null -w '%{http_code}' --max-time 5 "$url" || true)"
    [[ $code == 200 ]] && break
    if ((waited >= HEALTH_TIMEOUT)) || systemctl is-failed --quiet "$name-app.service"; then
      journalctl -u "$name-app.service" -n 60 --no-pager -o cat >&2 || true
      die "서버가 ${waited}초 안에 응답하지 않았습니다(마지막 응답: ${code:-없음}). 위 로그와 journalctl -u $name-app, -u $name-db 를 보세요."
    fi
    sleep 5
    waited=$((waited + 5))
  done
  # 서버가 떴으니 감시를 다시 켜고 한 번 돌립니다 (지금 상태가 ops-status.json 과 $name-status 에 바로 보이도록)
  rm -f "/run/$name-watch/maintenance"
  systemctl start "$name-watch.timer"
  systemctl start "$name-watch.service" || warn "감시를 한 번 돌리지 못했습니다. journalctl -u $name-watch 를 보세요."

  local addr name_opt=""
  addr="$(host_ip)"
  [[ $name == req ]] || name_opt=" --name $name"
  [[ $pull == yes ]] || name_opt+=" --no-pull"
  step "설치 완료"
  cat <<EOF
주소        $scheme://${addr:-<이 VM 의 IP>}:$port/
관리자      admin
EOF
  if [[ $first_secrets == yes ]]; then
    say "비밀번호    $admin_password   (처음 비밀번호. 첫 로그인 때 바꿉니다. $etc/admin-initial-password 에도 있습니다, root 만 읽음)"
  else
    say "비밀번호    그대로입니다. 첫 로그인 전이면 처음 비밀번호: sudo cat $etc/admin-initial-password"
  fi
  cat <<EOF
설정        $etc/application.yml (사이트 설정), $etc/app.env, $etc/db.env (비밀번호, root 만 읽음)
DB          PostgreSQL $pg_new, 127.0.0.1:$db_port (이 VM 안에서만 받고, 비밀번호가 있어야 붙습니다)
데이터      $data_dir/pg (DB), $data_dir/app/files (첨부 파일)
백업        $data_dir/backups, 매일 02:00 (한국 시간). 지금 한 번: sudo systemctl start $name-backup
로그        journalctl -u $name-app -f    (DB: -u $name-db, 백업: -u $name-backup)
이미지      $app_image, $db_image
업그레이드  새 태그 이미지로 같은 줄을 다시 실행합니다:
            sudo podman run --rm --network none $registry/req:<새 태그> install | sudo bash -s -- --registry $registry$name_opt
중지        sudo systemctl stop $name-app $name-db $name-pod     (시작: sudo systemctl start $name-pod $name-db $name-app)
상태        $name-status    (시험 알림: $name-status --test-alert)
EOF
  local chans="journald (journalctl -t $name-watch)"
  [[ -z $alert_email ]] || chans+=", 메일 $alert_email (SMTP $smtp)"
  [[ -z $alert_webhook ]] || chans+=", 웹훅 ${alert_webhook%%://*}://$(printf '%s' "${alert_webhook#*://}" | cut -d/ -f1)/..."
  say "알림        5분마다 점검하고, 상태가 바뀌면 알립니다: $chans"
  local old_pg
  for old_pg in "$data_dir"/pg-*.old; do
    [[ -d $old_pg ]] || continue
    say "이전 DB    $old_pg (판을 올리기 전의 데이터 폴더. 되돌릴 때 씁니다. 새 판으로 며칠 써 보고 되돌릴 일이 없으면 지웁니다: INSTALL.md)"
  done
  if [[ $selinux == off ]]; then
    warn "SELinux 가 Enforcing 이 아닙니다. 볼륨의 :Z 라벨은 SELinux 가 켜진 VM 에서만 뜻이 있습니다."
  fi
  trap - EXIT
  on_exit
}

# port_in_use <포트>: 이 VM 에서 그 TCP 포트를 누군가 듣고 있으면 참
port_in_use() {
  if command -v ss >/dev/null; then
    [[ -n "$(ss -Htln "sport = :$1" 2>/dev/null)" ]]
  else
    (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
  fi
}

# ---------- PostgreSQL 판 올리기 ----------
# 아래 함수들은 main 의 변수(podman, name, etc, data_dir, selinux_level, db_image)를 씁니다.
#
# 방법: 덤프와 복원 (pg_dumpall --globals-only 와 pg_dump -Fc 를 이전 판의 이미지로, pg_restore 를 새 판의 이미지로).
# pg_upgrade 를 쓰지 않는 까닭: pg_upgrade 는 이전 판과 새 판의 프로그램이 한 컨테이너에 함께 있어야 합니다. 그러려면 DB
# 이미지마다 이전 판의 PostgreSQL 을 하나 더 넣어야 하고(이미지가 커지고, 지원이 끝나 가는 판까지 CVE 검사를 받습니다), 다음 판
# 올리기에는 또 다른 판이 필요합니다. 덤프와 복원은 각 이미지가 제 판만 가지면 되고, 매일 백업(pg_dump -Fc)과 INSTALL.md 의
# 복원 순서와 같은 길이라 날마다 쓰이는 길입니다. req 의 데이터베이스는 작아서(첨부 파일은 DB 밖) 몇 분 안에 끝납니다.
# 이전 판의 데이터 폴더는 건드리지 않고 그대로 pg-<이전 판>.old 로 남깁니다(되돌리기). 새 데이터 폴더(pg-<새 판>.new)를
# 다 만들고 표마다 행 수를 맞춰 본 뒤에야(pg-upgrade/ready) 두 폴더의 이름을 바꾸므로, 어디서 끊겨도 다시 실행하면 됩니다.

# pg_major <이미지>: 그 DB 이미지의 PostgreSQL 메이저 판 (예: 18)
pg_major() {
  local v
  v="$("$podman" run --rm --network none --entrypoint postgres "$1" --version </dev/null 2>/dev/null)" || return 1
  v=${v##* }   # "postgres (PostgreSQL) 18.7" -> "18.7"
  v=${v%%.*}
  [[ $v =~ ^[0-9]+$ ]] || return 1
  printf '%s' "$v"
}

# finish_pg_switch <데이터 폴더>: 판 올리기가 새 데이터 폴더를 다 만들고 확인한 뒤 이름을 바꾸다 끊겼으면 마칩니다.
finish_pg_switch() {
  local d=$1 n
  [[ ! -s $d/pg/PG_VERSION ]] || return 0
  if [[ -f $d/pg-upgrade/ready ]]; then
    for n in "$d"/pg-*.new; do
      [[ -s $n/PG_VERSION ]] || continue
      if [[ -e $d/pg ]]; then rmdir "$d/pg" || die "$d/pg 가 비어 있지 않은데 PG_VERSION 이 없습니다. 아무것도 바꾸지 않았습니다."; fi
      mv -T -- "$n" "$d/pg"
      rm -rf -- "$d/pg-upgrade"
      say "PostgreSQL: 끊겼던 판 올리기를 마쳤습니다 ($n -> $d/pg)"
      return 0
    done
  fi
  if compgen -G "$d/pg-*.old" >/dev/null; then
    die "$d/pg 에 DB 데이터가 없는데 판을 올리기 전의 데이터 폴더($(compgen -G "$d/pg-*.old" | paste -sd ' '))가 있습니다. 아무것도 바꾸지 않았습니다. 되돌리는 중이면 INSTALL.md 의 \"PostgreSQL 판 올리기\"를 마저 따르세요."
  fi
  return 0
}

pgup_cleanup() {
  "$podman" rm -f --ignore -t 10 "$name-pgup-old" "$name-pgup-new" >/dev/null 2>&1 || true
}

# 끝날 때(멈춰도): 판 올리기가 남긴 임시 DB 컨테이너를 지웁니다. main 이 바꾸기 시작할 때 ON_EXIT_* 를 정하고 걸며, 다
# 마치면 직접 부릅니다. EXIT 트랩에서는 bash 판에 따라 main 의 지역 변수가 보이지 않아 따로 둡니다.
ON_EXIT_PODMAN="" ON_EXIT_NAME=""
on_exit() {
  [[ -n $ON_EXIT_PODMAN && -n $ON_EXIT_NAME ]] || return 0
  "$ON_EXIT_PODMAN" rm -f --ignore -t 10 "$ON_EXIT_NAME-pgup-old" "$ON_EXIT_NAME-pgup-new" >/dev/null 2>&1 || true
  rm -f "/run/$ON_EXIT_NAME-watch/maintenance"
}

# pg_temp <컨테이너> <이미지> <데이터 폴더> [podman run 옵션...]: 판 올리기에 쓰는 임시 DB. 네트워크 없이 컨테이너 안의 유닉스
# 소켓만 듣습니다. 빈 데이터 폴더면 entrypoint 가 만들기를 마치고 postgres 가 PID 1 이 된 뒤 접속을 받을 때까지 기다립니다.
pg_temp() {
  local c=$1 image=$2 dir=$3 i
  shift 3
  "$podman" rm -f --ignore "$c" >/dev/null 2>&1 || true
  "$podman" run -d --name "$c" --network none --security-opt "label=level:$selinux_level" "$@" \
    -v "$dir:/var/lib/postgresql/data:Z" "$image" -c listen_addresses= </dev/null >/dev/null || return 1
  for i in $(seq 300); do
    if "$podman" exec "$c" sh -c '[ "$(cat /proc/1/comm)" = postgres ] && pg_isready -q' </dev/null >/dev/null 2>&1; then
      return 0
    fi
    [[ "$("$podman" inspect --format '{{.State.Running}}' "$c" 2>/dev/null)" == true ]] || break
    sleep 1
  done
  "$podman" logs --tail 30 "$c" >&2 2>/dev/null || true
  return 1
}

pg_stop() {
  "$podman" stop -t 60 "$1" >/dev/null && "$podman" rm -f --ignore "$1" >/dev/null
}

# 표마다 행 수와 확장. 덤프 전과 복원 뒤가 같아야 합니다.
PG_COUNTS_SQL="select format('%I.%I', table_schema, table_name) || ' ' ||
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
from information_schema.tables
where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')
union all
select 'extension ' || extname from pg_extension
order by 1;"

# upgrade_pg <이전 판> <새 판> <이전 판의 DB 이미지>
upgrade_pg() {
  local from=$1 to=$2 old_image=$3
  local pg=$data_dir/pg work=$data_dir/pg-upgrade new_dir=$data_dir/pg-$to.new old_dir=$data_dir/pg-$from.old
  local old_c=$name-pgup-old new_c=$name-pgup-new db_user db_name
  db_user="$(get_env "$etc/db.env" POSTGRESQL_USER)"
  db_name="$(get_env "$etc/db.env" POSTGRESQL_DATABASE)"
  [[ -n $db_user && -n $db_name ]] || die "$etc/db.env 에서 DB 계정을 읽지 못했습니다. 아무것도 바꾸지 않았습니다."
  pg_fail() {
    die "$1. 이전 판의 데이터는 그대로입니다($pg). 이전 판으로 다시 띄우려면: sudo systemctl start $name-pod $name-db $name-app. 원인을 고친 뒤 같은 줄을 다시 실행하면 처음부터 다시 옮깁니다."
  }

  say "서버와 DB 를 멈춥니다."
  systemctl stop "$name-app.service" "$name-db.service" "$name-pod.service" 2>/dev/null || true
  pgup_cleanup
  rm -rf -- "$work" "$new_dir"
  install -d -m 0700 -o root -g root "$work"
  install -d -m 0700 -o 70 -g 70 "$new_dir"

  say "PostgreSQL $from 에서 덤프합니다 ($old_image)."
  pg_temp "$old_c" "$old_image" "$pg" || pg_fail "PostgreSQL $from 의 임시 DB 를 띄우지 못했습니다"
  "$podman" exec "$old_c" pg_dumpall --globals-only </dev/null >"$work/globals.sql" || pg_fail "계정을 덤프하지 못했습니다"
  "$podman" exec "$old_c" pg_dump -Fc -d "$db_name" </dev/null >"$work/db.dump" || pg_fail "데이터베이스를 덤프하지 못했습니다"
  "$podman" exec -i "$old_c" psql -XAtq -v ON_ERROR_STOP=1 -d "$db_name" <<<"$PG_COUNTS_SQL" >"$work/counts-old" \
    || pg_fail "행 수를 세지 못했습니다"
  pg_stop "$old_c" || pg_fail "PostgreSQL $from 의 임시 DB 를 멈추지 못했습니다"
  # ALTER SYSTEM 으로 바꾼 설정(postgresql.auto.conf)은 옮깁니다. 손으로 고친 postgresql.conf, pg_hba.conf 는 옮기지 않습니다.
  if grep -q -v -E '^[[:space:]]*(#|$)' "$pg/postgresql.auto.conf" 2>/dev/null; then cp "$pg/postgresql.auto.conf" "$work/"; fi
  say "덤프: 데이터베이스 $(du -h "$work/db.dump" | awk '{ print $1 }'), 표 $(grep -vc '^extension ' "$work/counts-old")개"

  say "PostgreSQL $to 에 복원합니다."
  pg_temp "$new_c" "$db_image" "$new_dir" --env-file "$etc/db.env" || pg_fail "PostgreSQL $to 의 임시 DB 를 띄우지 못했습니다"
  # 계정: entrypoint 가 이미 만든 두 계정의 CREATE ROLE 만 빼고 그대로 (비밀번호 해시, 손으로 더한 계정)
  grep -v -x -F -e 'CREATE ROLE postgres;' -e "CREATE ROLE $db_user;" "$work/globals.sql" \
    | "$podman" exec -i "$new_c" psql -X -q -v ON_ERROR_STOP=1 -d postgres >/dev/null \
    || pg_fail "계정을 복원하지 못했습니다"
  "$podman" exec -i "$new_c" pg_restore -d "$db_name" --no-owner --role="$db_user" --exit-on-error --single-transaction \
    <"$work/db.dump" || pg_fail "데이터베이스를 복원하지 못했습니다"
  "$podman" exec "$new_c" vacuumdb -q --analyze-only -d "$db_name" </dev/null || pg_fail "통계를 만들지 못했습니다(ANALYZE)"
  "$podman" exec -i "$new_c" psql -XAtq -v ON_ERROR_STOP=1 -d "$db_name" <<<"$PG_COUNTS_SQL" >"$work/counts-new" \
    || pg_fail "복원한 행 수를 세지 못했습니다"
  if ! cmp -s "$work/counts-old" "$work/counts-new"; then
    diff "$work/counts-old" "$work/counts-new" >&2 || true
    pg_fail "복원한 표의 행 수가 덤프 전과 다릅니다 (위 diff)"
  fi
  local trgm
  trgm="$("$podman" exec -i "$new_c" psql -XAtq -d "$db_name" <<<"select coalesce(array_length(show_trgm('증거금'), 1), 0)" || true)"
  [[ $trgm =~ ^[1-9][0-9]*$ ]] || pg_fail "새 판에서 한글 trigram 검색이 되지 않습니다 (show_trgm: ${trgm:-없음})"
  pg_stop "$new_c" || pg_fail "PostgreSQL $to 의 임시 DB 를 멈추지 못했습니다"
  if [[ -f $work/postgresql.auto.conf ]]; then
    install -m 0600 -o 70 -g 70 "$work/postgresql.auto.conf" "$new_dir/postgresql.auto.conf"
    pg_temp "$new_c" "$db_image" "$new_dir" \
      || pg_fail "옮긴 ALTER SYSTEM 설정($pg/postgresql.auto.conf)으로는 PostgreSQL $to 의 DB 가 시작하지 않습니다. 이전 판에서 그 설정을 ALTER SYSTEM RESET 으로 지우세요"
    pg_stop "$new_c" || pg_fail "PostgreSQL $to 의 임시 DB 를 멈추지 못했습니다"
  fi
  say "복원: 표 $(grep -vc '^extension ' "$work/counts-new")개의 행 수가 같고, 한글 검색(show_trgm)이 됩니다."

  # 다 만든 새 데이터 폴더로 바꿉니다. ready 뒤에 끊기면 다음 실행이 finish_pg_switch 로 마칩니다.
  : >"$work/ready"
  sync
  mv -T -- "$pg" "$old_dir"
  mv -T -- "$new_dir" "$pg"
  sync
  rm -rf -- "$work"
  say "PostgreSQL $to 판으로 옮겼습니다. 이전 판의 데이터 폴더: $old_dir (되돌릴 때 씁니다)"
}

# 파이프로 받은 스크립트를 다 읽은 뒤에 실행합니다 (중간의 명령이 표준 입력을 먹지 않도록).
main "$@"
