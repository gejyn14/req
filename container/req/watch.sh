#!/bin/bash
# req 감시 (컨테이너 설치). 설치 스크립트가 /usr/local/libexec/<이름>/watch.sh 에 두고, <이름>-watch.timer 가 5분마다
# <이름>-watch.service 로 돌립니다. 운영자는 <이름>-status (기본 req-status) 로 봅니다.
#   watch.sh check               점검하고, 상태가 바뀌었으면 알립니다 (타이머)
#   watch.sh status              지금 상태를 짧게 보입니다 (req-status)
#   watch.sh status --test-alert 시험 알림을 모든 알림 경로로 보냅니다 (req-status --test-alert)
# 점검: 서버 응답(/actuator/health, 2번 이어서 실패해야 문제), DB 접속(2번 이어서), 디스크 여유(데이터 폴더와 /var),
# 마지막 백업(26시간 안), 직접 받는 HTTPS 의 인증서(30일 안에 만료), systemd 유닛(실패, 되풀이되는 재시작, 백업 타이머).
# 알림: 상태가 바뀔 때만 보내고, 문제가 이어지면 하루에 한 번 다시, 풀리면 복구를 보냅니다. 경로는 journald(늘, 태그
# <이름>-watch, 문제는 err/warning), 메일(alert.env 의 REQ_ALERT_EMAIL, REQ_ALERT_SMTP), 웹훅(REQ_ALERT_WEBHOOK, JSON POST).
# 서버의 관리자 화면에도 알리도록 <데이터 폴더>/app/ops-status.json 에 지금 문제를 씁니다(서버의 /api/admin/ops-status).
# RHEL 8 최소 설치에 있는 것만 씁니다: bash, curl, coreutils, findutils, gawk, sed, util-linux(logger), systemd, podman.
# 환경 변수: REQ_NAME (설정은 /etc/<이름>/install.env, alert.env 에서 읽습니다)
set -euo pipefail

: "${REQ_NAME:?REQ_NAME 이 없습니다 (설치 스크립트가 만든 유닛이나 <이름>-status 로 실행합니다)}"
NAME=$REQ_NAME
ETC=/etc/$NAME
STATE_DIR=/var/lib/$NAME-watch   # 알린 상태 (재부팅 뒤에도 복구 알림을 보내도록)
RUN_DIR=/run/$NAME-watch         # 디스크가 차 STATE_DIR 에 못 쓸 때의 사본, 설치 중 표시(maintenance)
WARN_PCT=15                      # 여유 공간이 이 비율(%)보다 적거나
WARN_KB=$((5 * 1024 * 1024))     # 5GB 보다 적으면 경고
CRIT_PCT=5                       # 이 비율보다 적으면 심각
BACKUP_MAX_AGE=$((26 * 3600))    # 마지막 백업이 이보다 오래되면 심각 (백업은 매일 02:00)
CERT_WARN_DAYS=30
REMIND=$((24 * 3600))            # 문제가 이어지면 이만큼마다 다시 알립니다
MAINTENANCE_MAX=$((3 * 3600))    # 설치 스크립트가 도는 동안(표시가 이보다 새것일 때) 서버와 DB 는 보지 않습니다
CHECKS=(app db disk_data disk_var backup cert units)

get_env() {
  [[ -f $1 ]] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n 1
}

PORT="$(get_env "$ETC/install.env" REQ_PORT)"
DB_PORT="$(get_env "$ETC/install.env" REQ_DB_PORT)"
DATA_DIR="$(get_env "$ETC/install.env" REQ_DATA_DIR)"
HTTPS="$(get_env "$ETC/install.env" REQ_HTTPS)"
TAG="$(get_env "$ETC/install.env" REQ_TAG)"
REGISTRY="$(get_env "$ETC/install.env" REQ_REGISTRY)"
EMAIL="$(get_env "$ETC/alert.env" REQ_ALERT_EMAIL)"
SMTP="$(get_env "$ETC/alert.env" REQ_ALERT_SMTP)"
FROM="$(get_env "$ETC/alert.env" REQ_ALERT_FROM)"
WEBHOOK="$(get_env "$ETC/alert.env" REQ_ALERT_WEBHOOK)"
[[ -n $PORT && -n $DATA_DIR ]] || { echo "$ETC/install.env 를 읽지 못했습니다." >&2; exit 1; }
HOST="$(uname -n)"
FROM=${FROM:-$NAME@$HOST}
SCHEME=http
[[ $HTTPS == yes ]] && SCHEME=https
NOW="$(date +%s)"

declare -A S=() # 지난 점검의 상태: n_<점검>=알린 수준, t_=알린 때, m_=알린 글, since_=문제가 생긴 때, 그 밖의 셈
declare -A L=() # 이번 점검의 수준: ok, warn, crit, skip(알 수 없음: 지난 수준을 그대로 둡니다)
declare -A M=() # 이번 점검의 글

# ---------- 상태 파일 ----------

load_state() {
  local f="" c line
  for c in "$STATE_DIR/state" "$RUN_DIR/state"; do
    [[ -f $c ]] || continue
    if [[ -z $f || $c -nt $f ]]; then f=$c; fi
  done
  [[ -n $f ]] || return 0
  while IFS= read -r line; do
    [[ $line =~ ^[a-z_]+= ]] && S[${line%%=*}]=${line#*=}
  done <"$f"
  return 0
}

save_state() {
  local k body="" dir tmp
  for k in "${!S[@]}"; do body+="$k=${S[$k]}"$'\n'; done
  for dir in "$STATE_DIR" "$RUN_DIR"; do
    mkdir -p -m 0700 "$dir" 2>/dev/null || continue
    tmp="$(mktemp "$dir/.state.XXXXXX" 2>/dev/null)" || continue
    if printf '%s' "$body" >"$tmp" 2>/dev/null && mv -f "$tmp" "$dir/state"; then
      # 디스크에 썼으면 /run 의 사본은 지웁니다 (load_state 가 더 새 것을 읽습니다)
      [[ $dir == "$STATE_DIR" ]] && rm -f "$RUN_DIR/state"
      return 0
    fi
    rm -f "$tmp"
  done
  echo "<4>상태 파일을 쓰지 못했습니다 ($STATE_DIR, $RUN_DIR)." >&2
}

# ---------- 점검 ----------

# health: 서버의 /actuator/health 응답 코드 (응답이 없으면 000)
health() {
  curl -ks -o /dev/null -w '%{http_code}' --max-time 15 "$SCHEME://127.0.0.1:$PORT/actuator/health" 2>/dev/null || true
}

db_ready() {
  timeout 30 podman exec "$NAME-db" pg_isready -q -h 127.0.0.1 -p "$DB_PORT" </dev/null >/dev/null 2>&1
}

# strike <점검> <성공 여부 0/1> <실패 글>: 2번 이어서 실패해야 문제로 봅니다. 한 번 실패는 지난 수준을 그대로 둡니다.
strike() {
  local key=$1 good=$2 msg=$3 n
  if ((good)); then
    S[fails_$key]=0
    L[$key]=ok
    M[$key]=""
    return 0
  fi
  n=$((${S[fails_$key]:-0} + 1))
  S[fails_$key]=$n
  if ((n >= 2)); then
    L[$key]=crit
    M[$key]="$msg (${n}번 이어서)"
  else
    L[$key]=skip
  fi
}

check_app() {
  local code
  code="$(health)"
  if [[ $code == 200 ]]; then strike app 1 ""; else strike app 0 "서버가 응답하지 않습니다 (HTTP ${code:-000})"; fi
}

check_db() {
  if db_ready; then strike db 1 ""; else strike db 0 "DB 가 접속을 받지 않습니다 ($NAME-db, 127.0.0.1:$DB_PORT)"; fi
}

# disk_info <경로>: "<전체 KB> <남은 KB> <마운트 위치>"
disk_info() {
  df -Pk -- "$1" 2>/dev/null | awk 'NR == 2 { print $2, $4, $6 }'
}

gb() { awk -v k="$1" 'BEGIN { printf "%.1fGB", k / 1048576 }'; }

check_disk() { # check_disk <점검> <경로>
  local key=$1 path=$2 size avail mount pct
  read -r size avail mount <<<"$(disk_info "$path")" || true
  if [[ ! ${size:-} =~ ^[0-9]+$ ]] || ((size == 0)); then
    L[$key]=skip
    return 0
  fi
  pct=$((avail * 100 / size))
  if ((pct < CRIT_PCT)); then
    L[$key]=crit
  elif ((pct < WARN_PCT || avail < WARN_KB)); then
    L[$key]=warn
  else
    L[$key]=ok
    M[$key]=""
    return 0
  fi
  local where=$path
  [[ $mount == "$path" ]] || where+=" ($mount 디스크)"
  M[$key]="디스크 여유 공간이 적습니다: $where $(gb "$avail") 남음 (${pct}%)"
}

# last_backup: 가장 새 백업(.dump 와 -files.tar.gz 가 둘 다 있는 것)의 "<시각(초)> <.dump 경로>". 없으면 빈 값.
last_backup() {
  local t f
  while read -r t f; do
    if [[ -f ${f%.dump}-files.tar.gz ]]; then
      printf '%s %s\n' "${t%.*}" "$f"
      return 0
    fi
  done < <(find "$DATA_DIR/backups" -maxdepth 1 -type f -name 'req-[0-9]*-[0-9]*.dump' -printf '%T@ %p\n' 2>/dev/null | sort -rn)
  return 0
}

ago() { # ago <초>: "3시간 전" 처럼
  local s=$1
  if ((s < 3600)); then echo "$((s / 60))분 전"; elif ((s < 172800)); then echo "$((s / 3600))시간 전"; else echo "$((s / 86400))일 전"; fi
}

kst() { TZ=Asia/Seoul date -d "@$1" '+%Y-%m-%d %H:%M'; }

check_backup() {
  local t f base
  if systemctl is-failed --quiet "$NAME-backup.service" 2>/dev/null; then
    L[backup]=crit
    M[backup]="마지막 백업이 실패했습니다 (journalctl -u $NAME-backup)"
    return 0
  fi
  read -r t f <<<"$(last_backup)" || true
  if [[ -n ${t:-} ]]; then
    if ((NOW - t > BACKUP_MAX_AGE)); then
      L[backup]=crit
      M[backup]="마지막 백업이 $(ago $((NOW - t)))입니다 ($(kst "$t"), $DATA_DIR/backups)"
      return 0
    fi
  else
    # 아직 한 번도 없으면 백업 폴더를 만든 때부터 셉니다 (처음 설치 직후는 문제가 아닙니다)
    base="$(stat -c %Y "$DATA_DIR/backups" 2>/dev/null || echo "$NOW")"
    if ((NOW - base > BACKUP_MAX_AGE)); then
      L[backup]=crit
      M[backup]="백업이 하나도 없습니다 ($DATA_DIR/backups)"
      return 0
    fi
  fi
  L[backup]=ok
  M[backup]=""
}

# cert_end: 서버가 내보이는 인증서의 만료 시각(초). 직접 HTTPS 가 아니거나 서버가 응답하지 않으면 빈 값.
cert_end() {
  local d
  [[ $HTTPS == yes ]] || return 0
  d="$(curl -kv -o /dev/null --max-time 15 "https://127.0.0.1:$PORT/actuator/health" 2>&1 | sed -n 's/^\* *expire date: *//p' | head -n 1)" || true
  [[ -n $d ]] && date -d "$d" +%s 2>/dev/null || true
}

check_cert() {
  local end days
  if [[ $HTTPS != yes ]]; then
    L[cert]=ok
    M[cert]=""
    return 0
  fi
  end="$(cert_end)"
  if [[ -z $end ]]; then
    L[cert]=skip # 서버가 응답하지 않으면 서버 점검이 알립니다
    return 0
  fi
  days=$(((end - NOW) / 86400))
  if ((end <= NOW)); then
    L[cert]=crit
    M[cert]="HTTPS 인증서가 만료되었습니다 ($(kst "$end"))"
  elif ((days < CERT_WARN_DAYS)); then
    L[cert]=warn
    M[cert]="HTTPS 인증서가 ${days}일 뒤 만료됩니다 ($(kst "$end")). 새 인증서로 설치 스크립트를 --cert 와 함께 다시 실행하세요"
  else
    L[cert]=ok
    M[cert]=""
  fi
}

check_units() {
  local u n prev msgs=()
  for u in pod db app; do
    if systemctl is-failed --quiet "$NAME-$u.service" 2>/dev/null; then
      msgs+=("$NAME-$u 유닛이 멈췄습니다(failed)")
    fi
  done
  for u in db app; do
    n="$(systemctl show -p NRestarts --value "$NAME-$u.service" 2>/dev/null || true)"
    [[ $n =~ ^[0-9]+$ ]] || continue
    prev=${S[restarts_$u]:-$n}
    S[restarts_$u]=$n
    if ((n - prev >= 3)); then msgs+=("$NAME-$u 유닛이 5분 동안 $((n - prev))번 다시 시작했습니다"); fi
  done
  if ! systemctl is-active --quiet "$NAME-backup.timer" 2>/dev/null; then
    msgs+=("백업 타이머($NAME-backup.timer)가 꺼져 있습니다")
  fi
  if ((${#msgs[@]})); then
    L[units]=crit
    M[units]="$(IFS=,; printf '%s' "${msgs[*]}" | sed 's/,/, /g')"
  else
    L[units]=ok
    M[units]=""
  fi
}

# 설치 스크립트가 도는 중인지: 스크립트가 적은 표시(그 PID)가 있고 그 프로세스가 살아 있으며, 3시간이 넘지 않았을 때
maintenance() {
  local f=$RUN_DIR/maintenance t pid
  [[ -f $f ]] || return 1
  pid="$(head -c 32 "$f" 2>/dev/null | tr -dc 0-9)"
  [[ -n $pid ]] && kill -0 "$pid" 2>/dev/null || return 1
  t="$(stat -c %Y "$f" 2>/dev/null || echo 0)"
  ((NOW - t < MAINTENANCE_MAX))
}

run_checks() {
  if maintenance; then
    L[app]=skip L[db]=skip L[units]=skip L[cert]=skip
  else
    check_app
    check_db
    check_units
    check_cert
  fi
  check_disk disk_data "$DATA_DIR"
  local data_mount var_mount
  data_mount="$(disk_info "$DATA_DIR" | awk '{ print $3 }')"
  var_mount="$(disk_info /var | awk '{ print $3 }')"
  if [[ $var_mount == "$data_mount" ]]; then
    L[disk_var]=ok
    M[disk_var]=""
  else
    check_disk disk_var /var
  fi
  check_backup
}

# ---------- 알림 ----------

level_ko() { case "$1" in crit) echo 심각 ;; warn) echo 경고 ;; *) echo 정상 ;; esac; }
rank() { case "$1" in crit) echo 2 ;; warn) echo 1 ;; *) echo 0 ;; esac; }

# 지금 열린 문제 (알린 수준 기준): "<수준> <점검> <글>" 줄들
open_problems() {
  local k
  for k in "${CHECKS[@]}"; do
    [[ ${S[n_$k]:-ok} == ok ]] || printf '%s %s %s\n' "${S[n_$k]}" "$k" "${S[m_$k]:-}"
  done
}

worst() {
  local k w=ok
  for k in "${CHECKS[@]}"; do
    (($(rank "${S[n_$k]:-ok}") > $(rank "$w"))) && w=${S[n_$k]}
  done
  echo "$w"
}

json_str() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/}
  s=${s//$'\t'/ }
  printf '"%s"' "$s"
}

journal() { # journal <우선순위> <글>
  logger -t "$NAME-watch" -p "user.$1" -- "$2" 2>/dev/null || printf '%s: %s\n' "$1" "$2" >&2
}

# mime_subject <제목>: RFC 2047 로 나눠 적은 제목 (낱말 단위로 45바이트까지, 빈칸은 앞 조각 안에 둡니다)
mime_subject() {
  local -a words
  local w chunk="" out="" i
  read -r -a words <<<"$1"
  for i in "${!words[@]}"; do
    w=${words[$i]}
    ((i + 1 < ${#words[@]})) && w+=" "
    if [[ -n $chunk ]] && (($(LC_ALL=C; printf '%s' "$chunk$w" | wc -c) > 45)); then
      out+="${out:+ }=?UTF-8?B?$(printf '%s' "$chunk" | base64 -w0)?="
      chunk=""
    fi
    chunk+=$w
  done
  [[ -n $chunk ]] && out+="${out:+ }=?UTF-8?B?$(printf '%s' "$chunk" | base64 -w0)?="
  printf '%s' "$out"
}

# mail_message <제목> <본문>: 보낼 메일 (줄 끝은 LF, 보낼 때 CRLF 로 바꿉니다)
mail_message() {
  printf 'From: %s\nTo: %s\nSubject: %s\nDate: %s\nMessage-ID: <%s.%s@%s>\nMIME-Version: 1.0\nContent-Type: text/plain; charset=UTF-8\nContent-Transfer-Encoding: base64\n\n' \
    "$FROM" "$EMAIL" "$(mime_subject "$1")" "$(LC_ALL=C date -R)" "$NOW" "$$" "$HOST"
  printf '%s\n' "$2" | base64 -w 76
}

# smtp_url: curl 에 넘길 주소. smtp.example:25 처럼 적었으면 smtp:// 를 붙입니다.
smtp_url() {
  local u=$SMTP
  [[ $u == *://* ]] || u="smtp://$u"
  [[ ${u#*://} == *:* ]] || u+=":25"
  printf '%s' "$u"
}

# send_mail <제목> <본문>: curl 의 SMTP 로 보냅니다. curl 이 SMTP 를 모르면(curl-minimal) bash 로 직접 말합니다(TLS 없는 smtp:// 만).
send_mail() {
  local url rcpt protos
  local -a rcpts args=()
  url="$(smtp_url)"
  IFS=, read -r -a rcpts <<<"$EMAIL"
  for rcpt in "${rcpts[@]}"; do args+=(--mail-rcpt "$rcpt"); done
  protos="$(curl -V 2>/dev/null | sed -n 's/^Protocols: *//p')" || true
  if [[ " $protos " == *" ${url%%://*} "* ]]; then
    mail_message "$1" "$2" | curl -sS --max-time 60 --crlf --url "$url" --mail-from "$FROM" "${args[@]}" -T - 2>&1
    return "${PIPESTATUS[1]}"
  fi
  [[ $url == smtp://* ]] || { echo "이 VM 의 curl 은 ${url%%://*} 를 모릅니다 (curl-minimal). smtp:// 릴레이를 쓰거나 curl 패키지를 설치하세요."; return 1; }
  mail_message "$1" "$2" | timeout 60 "$0" smtp-raw "${url#smtp://}" "$FROM" "${rcpts[@]}"
}

# smtp_raw <호스트:포트> <보내는 이> <받는 이>...: 표준 입력의 메일을 SMTP 로 보냅니다 (curl-minimal 용, bash 의 /dev/tcp).
smtp_raw() {
  local hostport=$1 from=$2 line code
  shift 2
  exec 3<>"/dev/tcp/${hostport%:*}/${hostport##*:}" || { echo "SMTP 에 연결하지 못했습니다: $hostport"; return 1; }
  reply() { # reply <기대 코드 앞자리>: 여러 줄 응답(250-...)의 마지막 줄까지 읽습니다
    while IFS= read -r -t 30 line <&3; do
      line=${line%$'\r'}
      code=${line:0:3}
      [[ ${line:3:1} == - ]] || break
    done
    [[ ${code:-} == "$1"* ]] || { echo "SMTP 응답: ${line:-없음}"; return 1; }
  }
  say3() { printf '%s\r\n' "$1" >&3; }
  reply 2
  say3 "EHLO $(uname -n)"; reply 2
  say3 "MAIL FROM:<$from>"; reply 2
  local r
  for r in "$@"; do say3 "RCPT TO:<$r>"; reply 2; done
  say3 DATA; reply 3
  while IFS= read -r line; do
    [[ $line == .* ]] && line=".$line"
    say3 "$line"
  done
  say3 .; reply 2
  say3 QUIT
  exec 3>&-
}

# send_webhook <제목> <본문> <수준>: JSON 을 POST 합니다. 2xx 면 성공.
send_webhook() {
  local code body="" k first=1 since
  body+="{\"text\":$(json_str "$1"$'\n'"$2"),\"name\":$(json_str "$NAME"),\"host\":$(json_str "$HOST"),"
  body+="\"level\":$(json_str "$3"),\"time\":$(json_str "$(TZ=Asia/Seoul date -d "@$NOW" --iso-8601=seconds)"),\"problems\":["
  for k in "${CHECKS[@]}"; do
    [[ ${S[n_$k]:-ok} == ok ]] && continue
    since=${S[since_$k]:-$NOW}
    ((first)) || body+=","
    first=0
    body+="{\"check\":$(json_str "$k"),\"level\":$(json_str "${S[n_$k]}"),\"message\":$(json_str "${S[m_$k]:-}"),\"since\":$since}"
  done
  body+="]}"
  code="$(printf '%s' "$body" | curl -sS -o /dev/null -w '%{http_code}' --max-time 30 \
    -H 'Content-Type: application/json; charset=utf-8' --data-binary @- "$WEBHOOK" 2>&1)" || true
  [[ $code =~ ^2[0-9][0-9]$ ]] && return 0
  echo "웹훅 응답: $code"
  return 1
}

# deliver <제목> <본문> <수준> [경로...]: 메일과 웹훅으로 보냅니다(설정된 것만). 실패한 경로는 S[fail_<경로>]=1 로 남겨
# 다음 점검 때 지금 상태를 다시 보냅니다. 경로를 적으면 그 경로로만 보냅니다.
deliver() {
  local subject=$1 body=$2 level=$3 ch err
  shift 3
  local -a chans=("$@")
  if ((${#chans[@]} == 0)); then
    [[ -n $EMAIL && -n $SMTP ]] && chans+=(email)
    [[ -n $WEBHOOK ]] && chans+=(webhook)
  fi
  for ch in "${chans[@]}"; do
    if [[ $ch == email ]]; then err="$(send_mail "$subject" "$body" 2>&1)" && err="" || err=${err:-실패}; fi
    if [[ $ch == webhook ]]; then err="$(send_webhook "$subject" "$body" "$level" 2>&1)" && err="" || err=${err:-실패}; fi
    if [[ -z $err ]]; then
      S[fail_$ch]=0
    else
      # 실패는 처음 한 번만 warning 으로 남깁니다 (5분마다 다시 해 봅니다)
      [[ ${S[fail_$ch]:-0} == 1 ]] || journal warning "알림을 보내지 못했습니다 ($ch): ${err//$'\n'/ }"
      S[fail_$ch]=1
    fi
  done
}

summary_body() { # summary_body <바뀐 것 줄들>
  local lv k msg
  printf '%s 서버 감시 (%s, %s), %s 한국 시간\n' "$NAME" "$HOST" "$SCHEME://$HOST:$PORT/" "$(kst "$NOW")"
  if [[ -n $1 ]]; then printf '\n바뀐 것\n%s\n' "$1"; fi
  local open
  open="$(open_problems)"
  if [[ -n $open ]]; then
    printf '\n지금 문제\n'
    while read -r lv k msg; do printf -- '- [%s] %s\n' "$(level_ko "$lv")" "$msg"; done <<<"$open"
  else
    printf '\n지금 문제는 없습니다.\n'
  fi
  printf '\n자세히: VM 에서 %s-status\n' "$NAME"
}

subject_for() { # subject_for <수준> <첫 글> [계속]
  local tag
  case "$1" in crit) tag="req 심각" ;; warn) tag="req 경고" ;; *) tag="req 복구" ;; esac
  printf '[%s] %s: %s' "$tag" "$HOST" "$2"
}

notify() {
  local k cur prev changes="" first="" n=0 lv msg chg=ok
  for k in "${CHECKS[@]}"; do
    cur=${L[$k]:-skip}
    [[ $cur == skip ]] && continue
    prev=${S[n_$k]:-ok}
    if [[ $cur != "$prev" ]]; then
      if [[ $cur == ok ]]; then
        changes+="- 풀림: ${S[m_$k]:-$k}"$'\n'
        journal notice "풀림: ${S[m_$k]:-$k}"
        [[ -n $first ]] || first="풀림: ${S[m_$k]:-$k}"
        unset "S[since_$k]" "S[m_$k]"
      else
        [[ $prev == ok ]] && S[since_$k]=$NOW
        changes+="- [$(level_ko "$cur")] ${M[$k]}"$'\n'
        journal "$([[ $cur == crit ]] && echo err || echo warning)" "$(level_ko "$cur"): ${M[$k]}"
        first="${M[$k]}"
        (($(rank "$cur") > $(rank "$chg"))) && chg=$cur
        S[m_$k]=${M[$k]}
      fi
      S[n_$k]=$cur
      S[t_$k]=$NOW
      n=$((n + 1))
    elif [[ $cur != ok ]]; then
      S[m_$k]=${M[$k]} # 같은 수준이면 글만 새로 (남은 공간 등)
      if ((NOW - ${S[t_$k]:-0} >= REMIND)); then
        changes+="- 계속 [$(level_ko "$cur")] ${M[$k]} ($(kst "${S[since_$k]:-$NOW}") 부터)"$'\n'
        journal "$([[ $cur == crit ]] && echo err || echo warning)" "계속 $(level_ko "$cur"): ${M[$k]}"
        [[ -n $first ]] || first="${M[$k]} (계속)"
        (($(rank "$cur") > $(rank "$chg"))) && chg=$cur
        S[t_$k]=$NOW
        n=$((n + 1))
      fi
    fi
  done
  local w
  w="$(worst)"
  if ((n > 0)); then
    # 제목의 수준은 이번에 바뀐 것의 수준입니다 (풀리기만 했으면 복구). 웹훅의 level 은 지금 가장 높은 수준입니다.
    [[ $w == ok ]] && first="모두 정상입니다"
    ((n > 1)) && first+=" 외 $((n - 1))건"
    deliver "$(subject_for "$chg" "$first")" "$(summary_body "${changes%$'\n'}")" "$w"
  else
    # 지난번에 못 보낸 경로에는 지금 상태를 다시 보냅니다
    local -a retry=()
    [[ ${S[fail_email]:-0} == 1 && -n $EMAIL && -n $SMTP ]] && retry+=(email)
    [[ ${S[fail_webhook]:-0} == 1 && -n $WEBHOOK ]] && retry+=(webhook)
    if ((${#retry[@]})); then
      first=""
      while read -r lv k msg; do # 가장 높은 수준의 첫 문제
        if [[ $lv == "$w" ]]; then first=$msg; break; fi
      done <<<"$(open_problems)"
      deliver "$(subject_for "$w" "${first:-모두 정상입니다} (다시 보냄)")" "$(summary_body "")" "$w" "${retry[@]}"
    fi
  fi
}

# 서버(관리자 화면)에 보일 지금 문제: <데이터 폴더>/app/ops-status.json (컨테이너 안의 /var/lib/req/ops-status.json)
write_app_status() {
  local dir=$DATA_DIR/app tmp body k first=1
  [[ -d $dir ]] || return 0
  body="{\"version\":1,\"name\":$(json_str "$NAME"),\"host\":$(json_str "$HOST"),\"checkedAt\":$NOW,\"problems\":["
  for k in "${CHECKS[@]}"; do
    [[ ${S[n_$k]:-ok} == ok ]] && continue
    ((first)) || body+=","
    first=0
    body+="{\"check\":$(json_str "$k"),\"level\":$(json_str "${S[n_$k]}"),\"message\":$(json_str "${S[m_$k]:-}"),\"since\":${S[since_$k]:-$NOW}}"
  done
  body+="]}"
  tmp="$(mktemp "$dir/.ops-status.XXXXXX" 2>/dev/null)" || return 0
  if printf '%s\n' "$body" >"$tmp" 2>/dev/null; then
    chmod 0644 "$tmp"
    chcon --reference="$dir" "$tmp" 2>/dev/null || true # SELinux: 서버 컨테이너가 읽도록 폴더와 같은 라벨
    mv -f "$tmp" "$dir/ops-status.json" && return 0
  fi
  rm -f "$tmp"
}

cmd_check() {
  load_state
  run_checks
  notify
  S[last_run]=$NOW
  save_state
  write_app_status
}

# ---------- req-status ----------

mask_url() { # 웹훅 주소는 토큰이 들어 있을 수 있어 호스트까지만 보입니다
  local u=$1 rest
  rest=${u#*://}
  printf '%s://%s/...' "${u%%://*}" "${rest%%/*}"
}

cmd_status() {
  load_state
  local code t f size avail mount pct v n
  printf '%s 상태 (%s, %s)\n' "$NAME" "$HOST" "$(kst "$NOW")"
  code="$(health)"
  if [[ $code == 200 ]]; then v="정상"; else v="응답 없음 (HTTP ${code:-000})"; fi
  printf '서버     %s  %s://%s:%s/  이미지 %s/req:%s\n' "$v" "$SCHEME" "$HOST" "$PORT" "$REGISTRY" "$TAG"
  v="$(timeout 20 podman exec "$NAME-db" postgres --version </dev/null 2>/dev/null | awk '{ print $NF }' || true)"
  if db_ready; then printf 'DB       정상  PostgreSQL %s, 127.0.0.1:%s\n' "${v:-?}" "$DB_PORT"
  else printf 'DB       접속 안 됨  PostgreSQL %s, 127.0.0.1:%s\n' "${v:-?}" "$DB_PORT"; fi
  local paths=("$DATA_DIR") seen=""
  [[ "$(disk_info /var | awk '{ print $3 }')" == "$(disk_info "$DATA_DIR" | awk '{ print $3 }')" ]] || paths+=(/var)
  for f in "${paths[@]}"; do
    read -r size avail mount <<<"$(disk_info "$f")" || continue
    [[ ${size:-} =~ ^[0-9]+$ ]] && ((size > 0)) || continue
    pct=$((avail * 100 / size))
    seen+="${seen:+, }$f $(gb "$avail") 남음 (${pct}%)"
  done
  printf '디스크   %s\n' "$seen"
  read -r t f <<<"$(last_backup)" || true
  n="$(find "$DATA_DIR/backups" -maxdepth 1 -type f -name 'req-[0-9]*-[0-9]*.dump' 2>/dev/null | wc -l)"
  if [[ -n ${t:-} ]]; then
    printf '백업     마지막 %s (%s), %s개, %s\n' "$(kst "$t")" "$(ago $((NOW - t)))" "$n" "$DATA_DIR/backups"
  else
    printf '백업     아직 없습니다 (%s)\n' "$DATA_DIR/backups"
  fi
  v="$(systemctl show -p NextElapseUSecRealtime --value "$NAME-backup.timer" 2>/dev/null || true)"
  [[ -n $v && $v != n/a ]] && printf '         다음 백업 %s\n' "$(TZ=Asia/Seoul date -d "$v" '+%Y-%m-%d %H:%M' 2>/dev/null || echo "$v")"
  if [[ $HTTPS == yes ]]; then
    t="$(cert_end)"
    if [[ -n $t ]]; then printf '인증서   %s 까지 (%s일 남음)\n' "$(kst "$t")" "$(((t - NOW) / 86400))"
    else printf '인증서   읽지 못했습니다 (서버가 응답하지 않음)\n'; fi
  else
    printf '인증서   직접 받는 HTTPS 아님 (프록시 또는 HTTP)\n'
  fi
  local units="" u s
  for u in pod db app; do
    s="$(systemctl is-active "$NAME-$u.service" 2>/dev/null || true)"
    units+="${units:+, }$NAME-$u $s"
  done
  printf '유닛     %s\n' "$units"
  if [[ -n ${S[last_run]:-} ]]; then
    printf '감시     5분마다, 마지막 점검 %s (%s)\n' "$(kst "${S[last_run]}")" "$(ago $((NOW - S[last_run])))"
  else
    printf '감시     아직 점검하지 않았습니다 (%s-watch.timer)\n' "$NAME"
  fi
  local open lv k msg
  open="$(open_problems)"
  if [[ -n $open ]]; then
    printf '문제\n'
    while read -r lv k msg; do printf -- '  - [%s] %s (%s 부터)\n' "$(level_ko "$lv")" "$msg" "$(kst "${S[since_$k]:-$NOW}")"; done <<<"$open"
  else
    printf '문제     없음\n'
  fi
  local chans="journald ($NAME-watch)"
  if [[ -n $EMAIL ]]; then
    chans+=", 메일 $EMAIL (${SMTP:-SMTP 없음}, 보내는 이 $FROM)"
    if [[ ${S[fail_email]:-0} == 1 ]]; then chans+=" 마지막 전송 실패"; fi
  fi
  if [[ -n $WEBHOOK ]]; then
    chans+=", 웹훅 $(mask_url "$WEBHOOK")"
    if [[ ${S[fail_webhook]:-0} == 1 ]]; then chans+=" 마지막 전송 실패"; fi
  fi
  printf '알림     %s\n' "$chans"
  for f in "$DATA_DIR"/pg-*.old; do
    [[ -d $f ]] || continue
    printf '이전 DB  %s (%s, %s). 되돌릴 일이 없으면 지웁니다 (INSTALL.md)\n' "$f" \
      "$(du -sh "$f" 2>/dev/null | awk '{ print $1 }')" "$(kst "$(stat -c %Y "$f")")"
  done
}

cmd_test_alert() {
  local subject body rc=0 err
  subject="[req 시험] $HOST: 시험 알림입니다"
  body="$(printf '%s 의 시험 알림입니다 (%s, %s 한국 시간). 받았으면 알림 설정이 맞습니다.\n문제가 생기면 이 경로로 알립니다.' \
    "$NAME" "$HOST" "$(kst "$NOW")")"
  if logger -t "$NAME-watch" -p user.warning -- "시험 알림입니다 ($NAME-status --test-alert)" 2>/dev/null; then
    echo "journald: 남겼습니다 (journalctl -t $NAME-watch)"
  else
    echo "journald: 실패 (logger)"
    rc=1
  fi
  if [[ -n $EMAIL && -n $SMTP ]]; then
    if err="$(send_mail "$subject" "$body" 2>&1)"; then echo "메일: 보냈습니다 ($EMAIL, $(smtp_url))"
    else echo "메일: 실패 ($(smtp_url)): $err"; rc=1; fi
  else
    echo "메일: 설정 없음 (--alert-email, --smtp)"
  fi
  if [[ -n $WEBHOOK ]]; then
    if err="$(send_webhook "$subject" "$body" warn 2>&1)"; then echo "웹훅: 보냈습니다 ($(mask_url "$WEBHOOK"))"
    else echo "웹훅: 실패 ($(mask_url "$WEBHOOK")): $err"; rc=1; fi
  else
    echo "웹훅: 설정 없음 (--alert-webhook)"
  fi
  return "$rc"
}

case "${1:-check}" in
  check) cmd_check ;;
  status)
    case "${2:-}" in
      "") cmd_status ;;
      --test-alert) cmd_test_alert ;;
      -h | --help) echo "사용법: $NAME-status [--test-alert]   지금 상태를 보거나, 시험 알림을 보냅니다." ;;
      *) echo "모르는 옵션: $2 (사용법: $NAME-status [--test-alert])" >&2; exit 2 ;;
    esac
    ;;
  smtp-raw) shift; smtp_raw "$@" ;;
  *) echo "사용법: watch.sh check | status [--test-alert]" >&2; exit 2 ;;
esac
