#!/usr/bin/env bash
# Smoke test of the Linux bundle (run ./gradlew bundle first). It needs podman, the images postgres:16 and
# debian:bookworm-slim (linux/amd64), and a JDK 17+ javac (JAVAC, else javac on PATH): the bundled Temurin JRE has no
# jdk.compiler, so it cannot run a .java file by itself and the two probes are compiled here. Nothing is downloaded.
#   1. Unpacks build/dist/req-*-linux-x64.tar.gz into a temp folder, checks config/application.yml is mode 600 in it,
#      and fills it in.
#   2. Starts postgres:16 and the bundle (in debian:bookworm-slim, amd64, through a symlink to bin/req.sh) in the pod
#      req-smoke, which has no network.
#   3. Waits for port 8080 and prints UP from /actuator/health, fetched by the bundled java (Health).
#   4. Through the bundled java (Smoke): the TLS proxy headers are honoured from the proxy (Secure session cookie, /ws
#      accepted from the proxied origin, refused otherwise) and an attachment upload is stored. The proxy is 127.0.0.1,
#      the address the shipped server.tomcat.remoteip.internal-proxies names; [::1] stands for any other LAN machine,
#      whose X-Forwarded-* must change nothing. A forged X-Forwarded-For is checked against the audit log.
#   5. Runs bin/backup.sh in the postgres container (it has pg_dump, psql and bash) against 16 older backups and checks
#      the dump with pg_restore --list, the stored file in the files archive without imports/, that both are readable
#      by their owner only, and that 14 of each are kept, newest first.
#   6. Runs bin/backup.sh with REQ_STORAGE_DIR at a missing folder and at a folder with no attachment files, beside a
#      backup holding the lock, and with no psql: each must fail with 백업 중단 and leave the backups exactly as they were.
#   7. Moves data/files to another folder behind a symlink, as an admin moving it to a bigger disk would, and runs
#      bin/backup.sh: it must back up the folder the symlink names.
#   8. Restore drill (INSTALL §8): stops the server, restores the newest dump with pg_restore --exit-on-error
#      --single-transaction into a fresh database owned and restored by a role that is no superuser (as req is at a
#      site), unpacks the newest files archive into an empty folder, starts the bundle on the two (it makes imports/,
#      which the archive leaves out), and through the bundled java (Drill) logs in, reads the 화면 list and downloads
#      the file uploaded in step 4: same bytes.
# Checks after step 3 do not stop the run; it fails at the end listing every one that did not hold.
# The pod is always removed at the end; no other container is touched.
set -euo pipefail
cd "$(dirname "$0")/.."

POD=req-smoke
PG_IMAGE=docker.io/library/postgres:16
APP_IMAGE=docker.io/library/debian:bookworm-slim
START_TIMEOUT=${START_TIMEOUT:-300} # seconds; the amd64 JVM may run emulated (arm64 Mac)
DB_PW=smoke-db-pw
ADMIN_PW='Smoke!admin1'

shopt -s nullglob
bundles=(build/dist/req-*-linux-x64.tar.gz)
shopt -u nullglob
if (( ${#bundles[@]} != 1 )); then
  echo "expected exactly one build/dist/req-*-linux-x64.tar.gz (run ./gradlew bundle), found ${#bundles[@]}" >&2
  exit 1
fi

work="$(mktemp -d)"
cleanup() {
  podman pod rm -f "$POD" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
fail() {
  echo "FAIL: $*" >&2
  echo "---- last lines of the server log" >&2
  podman logs --tail 60 "$POD-app" >&2 2>/dev/null || true
  exit 1
}
failures=()
check() { # check <what> <command...>: notes a check that does not hold and goes on
  local what=$1
  shift
  if "$@"; then echo "ok: $what"; else echo "NOT OK: $what" >&2; failures+=("$what"); fi
}

echo "== unpack ${bundles[0]}"
tar -xzf "${bundles[0]}" -C "$work"
config_mode="$(tar -tvzf "${bundles[0]}" req/config/application.yml | cut -c1-10)"
check "config/application.yml, which will hold the DB password, is shipped readable by its owner only ($config_mode)" \
  test "$config_mode" == -rw-------
app="$work/req"
cfg="$app/config/application.yml"
sed -i.orig \
  -e 's#^    url: jdbc:postgresql://localhost:5432/req$#    url: jdbc:postgresql://127.0.0.1:5432/req#' \
  -e "s#^    password: CHANGE_ME\$#    password: $DB_PW#" \
  -e "s#^    admin-password: CHANGE_ME\$#    admin-password: $ADMIN_PW#" "$cfg"
rm -f "$cfg.orig"
grep -q '^    url: jdbc:postgresql://127.0.0.1:5432/req$' "$cfg" || fail "could not point config/application.yml at 127.0.0.1:5432"
if grep -nE '^[^#]*CHANGE_ME' "$cfg"; then fail "a CHANGE_ME placeholder is left in config/application.yml"; fi

smoke="$work/smoke"
backup="$work/backup"
mkdir -p "$smoke" "$backup"
printf '127.0.0.1:5432:req:req:%s\n' "$DB_PW" > "$smoke/pgpass"
chmod 600 "$smoke/pgpass"

cat > "$smoke/Health.java" <<'EOF'
public class Health { public static void main(String[] a) throws Exception { var b = java.net.http.HttpClient.newHttpClient().send(java.net.http.HttpRequest.newBuilder(java.net.URI.create("http://127.0.0.1:8080/actuator/health")).build(), java.net.http.HttpResponse.BodyHandlers.ofString()).body(); var m = java.util.regex.Pattern.compile("\"status\":\"(\\w+)\"").matcher(b); System.out.println(m.find() ? m.group(1) : b); } }
EOF

cat > "$smoke/Smoke.java" <<'EOF'
// Talks to the bundle as the company's TLS proxy would (X-Forwarded-*), with the cookies kept by hand: Java's cookie
// store would not send a Secure cookie over plain http. The proxy reaches the server from 127.0.0.1, which the shipped
// internal-proxies names; a client on [::1] is any other machine, sending the same headers.
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.net.http.WebSocketHandshakeException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletionException;
import java.util.regex.Pattern;

public class Smoke {
static final String FROM_PROXY = "http://127.0.0.1:8080", ELSEWHERE = "http://[::1]:8080";
static final Map<String, String> PROXY = Map.of("X-Forwarded-Proto", "https", "X-Forwarded-Host", "req.example", "X-Forwarded-Port", "443");
static final HttpClient HTTP = HttpClient.newHttpClient();

/** One browser: where it reaches the server, the headers on every request, its cookies. */
static final class Client {
    final String base;
    final Map<String, String> headers;
    final Map<String, String> cookies = new LinkedHashMap<>();
    String sessionCookie = "";

    Client(String base, Map<String, String> headers) {
        this.base = base;
        this.headers = headers;
    }

    HttpResponse<String> call(String method, String path, HttpRequest.BodyPublisher body, String type) throws Exception {
        var b = HttpRequest.newBuilder(URI.create(base + path)).method(method, body).header("Content-Type", type);
        if (!method.equals("GET")) b.header("Origin", "https://req.example"); // as the browser sends it on a write
        headers.forEach(b::header);
        if (!cookies.isEmpty()) b.header("Cookie", cookieHeader());
        if (cookies.containsKey("XSRF-TOKEN")) b.header("X-XSRF-TOKEN", cookies.get("XSRF-TOKEN"));
        var res = HTTP.send(b.build(), HttpResponse.BodyHandlers.ofString());
        for (String c : res.headers().allValues("Set-Cookie")) {
            String pair = c.split(";", 2)[0];
            cookies.put(pair.substring(0, pair.indexOf('=')), pair.substring(pair.indexOf('=') + 1));
            if (pair.startsWith("JSESSIONID=")) sessionCookie = c;
        }
        return res;
    }

    HttpResponse<String> send(String method, String path, HttpRequest.BodyPublisher body, String type) throws Exception {
        var res = call(method, path, body, type);
        if (res.statusCode() != 200) throw new IllegalStateException(method + " " + path + " -> " + res.statusCode() + " " + res.body());
        return res;
    }

    HttpResponse<String> json(String method, String path, String body) throws Exception {
        return send(method, path, HttpRequest.BodyPublishers.ofString(body), "application/json");
    }

    /** A login as {@code login} with a wrong password: the server audits it with the client IP it believes. */
    int failLogin(String login) throws Exception {
        json("GET", "/actuator/health", ""); // the XSRF-TOKEN cookie
        return call("POST", "/api/auth/login", HttpRequest.BodyPublishers.ofString(credentials(login, "wrong")), "application/json").statusCode();
    }

    String cookieHeader() {
        return String.join("; ", cookies.entrySet().stream().map(e -> e.getKey() + "=" + e.getValue()).toList());
    }

    int handshake(String origin, boolean withHeaders) {
        var b = HTTP.newWebSocketBuilder().header("Cookie", cookieHeader()).header("Origin", origin);
        if (withHeaders) headers.forEach(b::header);
        try {
            b.buildAsync(URI.create(base.replaceFirst("^http", "ws") + "/ws"), new WebSocket.Listener() {}).join().abort();
            return 101;
        } catch (CompletionException e) {
            if (e.getCause() instanceof WebSocketHandshakeException h) return h.getResponse().statusCode();
            throw e;
        }
    }
}

static String credentials(String login, String password) {
    return "{\"login\":\"" + login + "\",\"password\":\"" + password + "\"}";
}

static Map<String, String> with(Map<String, String> headers, String name, String value) {
    var all = new LinkedHashMap<>(headers);
    all.put(name, value);
    return all;
}

static String first(String regex, String text) {
    var m = Pattern.compile(regex).matcher(text);
    if (!m.find()) throw new IllegalStateException("no " + regex + " in " + text);
    return m.group(1);
}

public static void main(String[] args) throws Exception {
    String adminPw = args[0], newPw = args[0] + "x9";
    var proxy = new Client(FROM_PROXY, PROXY);
    proxy.json("GET", "/actuator/health", "");
    proxy.json("POST", "/api/auth/login", credentials("admin", adminPw));
    System.out.println("session cookie Secure behind the proxy: " + proxy.sessionCookie.contains("Secure"));
    proxy.json("POST", "/api/auth/password", "{\"current\":\"" + adminPw + "\",\"next\":\"" + newPw + "\"}");
    String project = first("\"id\":(\\d+)", proxy.json("GET", "/api/projects", "").body());
    String item = first("\"createdIds\":\\[(\\d+)", proxy.json("POST", "/api/projects/" + project + "/batch",
            "{\"creates\":[{\"type\":\"SCREEN\",\"values\":{\"name\":\"smoke\"}}]}").body());

    byte[] file = ("smoke attachment " + UUID.randomUUID()).getBytes(StandardCharsets.UTF_8);
    String boundary = "----smoke" + UUID.randomUUID();
    var part = new java.io.ByteArrayOutputStream();
    part.writeBytes(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"smoke.txt\"\r\n"
            + "Content-Type: text/plain\r\n\r\n").getBytes(StandardCharsets.UTF_8));
    part.writeBytes(file);
    part.writeBytes(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
    proxy.send("POST", "/api/items/" + item + "/attachments", HttpRequest.BodyPublishers.ofByteArray(part.toByteArray()),
            "multipart/form-data; boundary=" + boundary);
    System.out.println("uploaded blob: " + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(file)));
    System.out.println("uploaded to item: " + item);

    System.out.println("ws https://req.example through the proxy: " + proxy.handshake("https://req.example", true));
    System.out.println("ws https://req.example without proxy headers: " + proxy.handshake("https://req.example", false));
    System.out.println("ws https://evil.example through the proxy: " + proxy.handshake("https://evil.example", true));

    // The same headers from a machine internal-proxies does not name are ignored, as they are from a proxy left out of it.
    var elsewhere = new Client(ELSEWHERE, PROXY);
    elsewhere.json("GET", "/actuator/health", "");
    elsewhere.json("POST", "/api/auth/login", credentials("admin", newPw));
    System.out.println("session cookie Secure from elsewhere: " + elsewhere.sessionCookie.contains("Secure"));
    System.out.println("ws https://req.example from elsewhere: " + elsewhere.handshake("https://req.example", true));

    // A forged X-Forwarded-For: through a proxy that appends the real client (nginx's $proxy_add_x_forwarded_for), and
    // straight from another machine. The shell reads back the IP each failed login was audited with.
    System.out.println("forged login through the proxy: "
            + new Client(FROM_PROXY, with(PROXY, "X-Forwarded-For", "203.0.113.66, 10.20.30.40")).failLogin("xff-proxy"));
    System.out.println("forged login from elsewhere: "
            + new Client(ELSEWHERE, with(PROXY, "X-Forwarded-For", "203.0.113.66")).failLogin("xff-elsewhere"));
}
}
EOF
cat > "$smoke/Drill.java" <<'EOF'
// The restore drill's server, as the company's proxy reaches it: log in with the password Smoke set, read the 화면 list,
// download the attachment of the item Smoke made and print the SHA-256 of what came back.
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.security.MessageDigest;
import java.util.HexFormat;

public class Drill {
public static void main(String[] args) throws Exception {
    String password = args[0], item = args[1];
    var proxy = new Smoke.Client(Smoke.FROM_PROXY, Smoke.PROXY);
    proxy.json("GET", "/actuator/health", "");
    proxy.json("POST", "/api/auth/login", Smoke.credentials("admin", password));
    String project = Smoke.first("\"id\":(\\d+)", proxy.json("GET", "/api/projects", "").body());
    String list = proxy.json("GET", "/api/projects/" + project + "/items?type=SCREEN", "").body();
    System.out.println("restored list has the item: " + list.contains("{\"id\":" + item + ","));
    String attachment = Smoke.first("\"id\":(\\d+)", proxy.json("GET", "/api/items/" + item + "/attachments", "").body());
    var b = HttpRequest.newBuilder(URI.create(proxy.base + "/api/attachments/" + attachment)).GET().header("Cookie", proxy.cookieHeader());
    proxy.headers.forEach(b::header);
    var res = Smoke.HTTP.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
    if (res.statusCode() != 200) throw new IllegalStateException("GET /api/attachments/" + attachment + " -> " + res.statusCode());
    System.out.println("restored blob: " + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(res.body())));
}
}
EOF
JAVAC="${JAVAC:-$(command -v javac || true)}"
[[ -n "$JAVAC" ]] || fail "no javac: set JAVAC or put a JDK 17+ on PATH"
"$JAVAC" --release 17 -d "$smoke" "$smoke/Health.java" "$smoke/Smoke.java" "$smoke/Drill.java"

echo "== pod $POD (no network)"
podman pod rm -f "$POD" >/dev/null 2>&1 || true
if [[ "$(podman image inspect --format '{{.Architecture}}' "$APP_IMAGE" 2>/dev/null || true)" != amd64 ]]; then
  podman pull --platform linux/amd64 "$APP_IMAGE"
fi
podman pod create --name "$POD" --network none >/dev/null
podman run -d --pod "$POD" --name "$POD-db" -e POSTGRES_USER=req -e POSTGRES_PASSWORD="$DB_PW" -e POSTGRES_DB=req \
  -v "$app:/req" -v "$smoke:/smoke" -v "$backup:/backup" "$PG_IMAGE" >/dev/null
for _ in $(seq 60); do
  podman exec "$POD-db" pg_isready -q -h 127.0.0.1 -U req 2>/dev/null && break
  sleep 1
done
podman exec "$POD-db" pg_isready -q -h 127.0.0.1 -U req || fail "postgres did not come up"

echo "== start the bundle (linux/amd64, bin/req.sh through a symlink, from /tmp)"
started=$(date +%s)
podman run -d --pod "$POD" --name "$POD-app" --platform linux/amd64 -v "$app:/req" -v "$smoke:/smoke" -w /tmp "$APP_IMAGE" \
  bash -c 'ln -s /req/bin/req.sh /usr/local/bin/req && exec req' >/dev/null
podman exec "$POD-app" timeout "$START_TIMEOUT" bash -c 'until (echo > /dev/tcp/127.0.0.1/8080) 2>/dev/null; do sleep 1; done' \
  || fail "port 8080 did not open within ${START_TIMEOUT}s"
echo "port 8080 open after $(( $(date +%s) - started ))s"

status="$(podman exec "$POD-app" /req/runtime/bin/java -cp /smoke Health)"
echo "$status"
[[ "$status" == UP ]] || fail "health is '$status', not UP"
check "the server made data/files/imports at start (the backup scripts look for it)" test -d "$app/data/files/imports"

echo "== TLS proxy headers, a forged X-Forwarded-For, an upload (internal-proxies: $(sed -n 's/^ *internal-proxies: *//p' "$cfg"))"
out="$(podman exec "$POD-app" /req/runtime/bin/java -cp /smoke Smoke "$ADMIN_PW")" || fail "Smoke: $out"
echo "$out"
said() { grep -qxF "$1" <<<"$out"; }
check "the session cookie is Secure behind the proxy" said 'session cookie Secure behind the proxy: true'
check "/ws takes the proxied origin" said 'ws https://req.example through the proxy: 101'
check "/ws refuses https://req.example without proxy headers" said 'ws https://req.example without proxy headers: 403'
check "/ws refuses a foreign origin" said 'ws https://evil.example through the proxy: 403'
check "proxy headers from elsewhere do not make the session cookie Secure" said 'session cookie Secure from elsewhere: false'
check "proxy headers from elsewhere do not open /ws for https://req.example" said 'ws https://req.example from elsewhere: 403'
audited="$(podman exec "$POD-db" psql -U req -d req -XAt -c "select login || ' ' || ip from audit_log where action = 'LOGIN_FAIL' and login like 'xff-%' order by id")"
echo "audit_log LOGIN_FAIL rows: $(tr '\n' ',' <<<"$audited")"
check "through the proxy, the audit log has the client the proxy saw, not the forged X-Forwarded-For" grep -qxF 'xff-proxy 10.20.30.40' <<<"$audited"
check "from elsewhere, the audit log has the real address, not the forged X-Forwarded-For" grep -qxF 'xff-elsewhere 0:0:0:0:0:0:0:1' <<<"$audited"
blob="$(sed -n 's/^uploaded blob: //p' <<<"$out")"
[[ -f "$app/data/files/${blob:0:2}/${blob:2:2}/$blob" ]] || fail "the upload is not in data/files"
[[ -d "$app/data/tmp" ]] || fail "data/tmp (spring.servlet.multipart.location) was not made"

echo "== bin/backup.sh (in $PG_IMAGE, through a symlink, from /tmp)"
for d in $(seq -w 1 16); do
  touch -t "202501${d}0100" "$backup/req-202501${d}-0100.dump" "$backup/req-202501${d}-0100-files.tar.gz"
done
touch -t 202501010000 "$backup/req-before-upgrade.dump" # a hand-made backup: not ours to delete
touch "$app/data/files/.upload-inflight.tmp"             # an upload being received: left out of the archive
backup_sh() { # backup_sh [NAME=value]: bin/backup.sh as cron would run it, through a symlink, from /tmp
  podman exec -w /tmp -e BACKUP_DIR=/backup -e PG_BIN=/usr/lib/postgresql/16/bin -e PGHOST=127.0.0.1 -e PGUSER=req \
    -e PGDATABASE=req -e PGPASSFILE=/smoke/pgpass -e "${1:-REQ_SMOKE=1}" "$POD-db" \
    bash -c 'ln -sf /req/bin/backup.sh /usr/local/bin/req-backup && req-backup'
}
backup_sh || fail "backup.sh failed"
podman exec -e BLOB="$blob" "$POD-db" bash -c '
  set -euo pipefail
  cd /backup
  dumps=(req-[0-9]*[0-9].dump); files=(req-[0-9]*-files.tar.gz)
  dump="${dumps[-1]}"; archive="${files[-1]}"
  [[ "$dump" == req-2025* || "$archive" == req-2025* ]] && { echo "no new backup"; exit 1; }
  echo "new: $dump $archive"
  toc="$(pg_restore --list "$dump")"; listing="$(tar -tzf "$archive")" # whole lists first: grep -q would cut a pipe short
  echo "pg_restore --list: $(grep -c "TABLE DATA" <<<"$toc") TABLE DATA entries"
  grep -q "TABLE DATA public attachment " <<<"$toc" || { echo "no attachment table data in the dump"; exit 1; }
  grep -qx "./${BLOB:0:2}/${BLOB:2:2}/$BLOB" <<<"$listing" || { echo "the stored file is not in the archive"; exit 1; }
  echo "files archive holds ./${BLOB:0:2}/${BLOB:2:2}/$BLOB"
  if grep -q "upload-inflight" <<<"$listing"; then echo "an in-flight upload temp file is in the archive"; exit 1; fi
  if grep -q "^\./imports" <<<"$listing"; then echo "imports/ (Excel being imported) is in the archive"; exit 1; fi
  echo "imports/ left out of the archive"
  modes="$(stat -c "%a %n" "$dump" "$archive")"
  [[ "$(cut -d" " -f1 <<<"$modes" | sort -u)" == 600 ]] || { echo "the backups are readable by others: $modes"; exit 1; }
  echo "both readable by their owner only (600)"
  echo "kept: ${#dumps[@]} dumps, ${#files[@]} files archives"
  (( ${#dumps[@]} == 14 && ${#files[@]} == 14 )) || exit 1
  for gone in 01 02 03; do [[ ! -e req-202501$gone-0100.dump && ! -e req-202501$gone-0100-files.tar.gz ]] || { echo "kept the old $gone"; exit 1; }; done
  [[ -e req-20250116-0100.dump && -e req-20250116-0100-files.tar.gz && -e req-before-upgrade.dump ]] || exit 1
  echo "oldest 3 of 16 earlier backups removed, newest kept, req-before-upgrade.dump untouched"
' || fail "backup checks"

echo "== bin/backup.sh with REQ_STORAGE_DIR at the wrong folder"
# stale: what a server once started on the default folder leaves there after req.storage.dir moved: imports/, no files
mkdir -p "$app/data/stale/imports"
snapshot() { podman exec "$POD-db" find /backup -type f -printf '%P %s %T@\n' | LC_ALL=C sort; }
before="$(snapshot)"
for dir in /req/data/missing /req/data/stale; do
  msg="$(backup_sh REQ_STORAGE_DIR="$dir" 2>&1)" && rc=0 || rc=$?
  echo "REQ_STORAGE_DIR=$dir: exit $rc: $msg"
  check "backup.sh fails for REQ_STORAGE_DIR=$dir" test "$rc" -ne 0
  check "backup.sh says why for REQ_STORAGE_DIR=$dir" grep -q '백업 중단' <<<"$msg"
  check "the 14 backups of each kind are untouched after REQ_STORAGE_DIR=$dir" test "$(snapshot)" == "$before"
done

echo "== bin/backup.sh beside a backup that holds the lock, and with no psql"
# flock holds BACKUP_DIR's lock while it runs backup.sh, as a backup started by hand holds it while cron's starts.
msg="$(podman exec -w /tmp -e BACKUP_DIR=/backup -e PG_BIN=/usr/lib/postgresql/16/bin -e PGHOST=127.0.0.1 -e PGUSER=req \
  -e PGDATABASE=req -e PGPASSFILE=/smoke/pgpass "$POD-db" flock /backup/.req-backup.lock /req/bin/backup.sh 2>&1)" && rc=0 || rc=$?
echo "beside another: exit $rc: $msg"
check "backup.sh stops while another backup holds the lock" test "$rc" -ne 0
check "backup.sh says another backup is running" grep -q '백업 중단: /backup 에 다른 백업이 돌고 있습니다' <<<"$msg"
check "the 14 backups of each kind are untouched beside another backup" test "$(snapshot)" == "$before"
msg="$(backup_sh PG_BIN=/usr/lib/postgresql/nowhere 2>&1)" && rc=0 || rc=$?
echo "PG_BIN=/usr/lib/postgresql/nowhere: exit $rc: $msg"
check "backup.sh fails with no psql" test "$rc" -ne 0
check "backup.sh says psql is missing" grep -q '백업 중단: /usr/lib/postgresql/nowhere/psql 을 찾을 수 없습니다' <<<"$msg"
check "the 14 backups of each kind are untouched with no psql" test "$(snapshot)" == "$before"

echo "== bin/backup.sh with data/files moved to another disk and left behind a symlink"
mv "$app/data/files" "$app/data/bigdisk"
ln -s bigdisk "$app/data/files"
msg="$(backup_sh 2>&1)" && rc=0 || rc=$?
echo "exit $rc: $msg"
check "backup.sh backs up a data/files that is a symlink" test "$rc" -eq 0
listing="$(podman exec "$POD-db" bash -c 'files=(/backup/req-[0-9]*-files.tar.gz); tar -tzf "${files[-1]}"')"
check "the files archive made through the symlink holds the stored file" grep -qxF "./${blob:0:2}/${blob:2:2}/$blob" <<<"$listing"

echo "== restore drill: the newest backup into a fresh database and an empty folder, and req on the two (INSTALL §8)"
podman rm -f "$POD-app" >/dev/null # 1. the server stops
drill_db=req_drill
drill_pw=drill-db-pw
# 2. The database: a new one owned by a role that is no superuser and restored by it, as req is at a site (the role's
# password is for the drill's server). 3. The files: unpacked into an empty folder.
podman exec -e DB="$drill_db" -e PW="$drill_pw" "$POD-db" bash -c '
  set -euo pipefail
  cd /backup
  dumps=(req-[0-9]*[0-9].dump); files=(req-[0-9]*-files.tar.gz)
  dump="${dumps[-1]}"; archive="${files[-1]}"
  [[ "${dump%.dump}" == "${archive%-files.tar.gz}" ]] || { echo "the newest dump and files archive are not a pair: $dump $archive"; exit 1; }
  echo "restoring $dump and $archive"
  psql -U req -d postgres -XAtq -v ON_ERROR_STOP=1 -v pw="$PW" <<<"create role drill login password :'"'"'pw'"'"';"
  createdb -U req -O drill -E UTF8 -T template0 "$DB"
  pg_restore -U drill -d "$DB" --no-owner --exit-on-error --single-transaction "$dump"
  count() { psql -U drill -d "$DB" -XAtq -c "select count(*) from $1"; }
  echo "restored: $(count item) items, $(count attachment) attachments, $(count blob_file) stored files"
  mkdir /req/data/restored
  tar -xzf "$archive" -C /req/data/restored
' || fail "the restore drill could not restore the newest backup"
# 4. The server starts on the restored database and files.
podman run -d --pod "$POD" --name "$POD-app" --platform linux/amd64 -v "$app:/req" -v "$smoke:/smoke" -w /tmp "$APP_IMAGE" \
  /req/bin/req.sh --spring.datasource.url="jdbc:postgresql://127.0.0.1:5432/$drill_db" --spring.datasource.username=drill \
  --spring.datasource.password="$drill_pw" --req.storage.dir=/req/data/restored >/dev/null
podman exec "$POD-app" timeout "$START_TIMEOUT" bash -c 'until (echo > /dev/tcp/127.0.0.1/8080) 2>/dev/null; do sleep 1; done' \
  || fail "the restored server did not open port 8080 within ${START_TIMEOUT}s"
check "the restored server is UP" test "$(podman exec "$POD-app" /req/runtime/bin/java -cp /smoke Health)" == UP
check "the restored server made imports/ in the restored folder, which the archive leaves out" test -d "$app/data/restored/imports"
item="$(sed -n 's/^uploaded to item: //p' <<<"$out")"
drill="$(podman exec "$POD-app" /req/runtime/bin/java -cp /smoke Drill "${ADMIN_PW}x9" "$item" 2>&1)" || fail "Drill: $drill"
echo "$drill"
check "the restored 화면 list has the item made before the backup" grep -qxF 'restored list has the item: true' <<<"$drill"
check "the restored server serves the file uploaded before the backup, byte for byte" grep -qxF "restored blob: $blob" <<<"$drill"

if (( ${#failures[@]} )); then
  printf 'NOT OK: %s\n' "${failures[@]}" >&2
  fail "${#failures[@]} checks did not hold"
fi
echo "SMOKE OK"
