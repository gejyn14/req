#!/usr/bin/env bash
# Smoke test of the Linux bundle (run ./gradlew bundle first). It needs podman, the images postgres:16 and
# debian:bookworm-slim (linux/amd64), and a JDK 17+ javac (JAVAC, else javac on PATH): the bundled Temurin JRE has no
# jdk.compiler, so it cannot run a .java file by itself and the two probes are compiled here. Nothing is downloaded.
#   1. Unpacks build/dist/req-*-linux-x64.tar.gz into a temp folder and fills in config/application.yml.
#   2. Starts postgres:16 and the bundle (in debian:bookworm-slim, amd64, through a symlink to bin/req.sh) in the pod
#      req-smoke, which has no network.
#   3. Waits for port 8080 and prints UP from /actuator/health, fetched by the bundled java (Health).
#   4. Through the bundled java (Smoke): the TLS proxy headers are honoured (Secure session cookie, /ws accepted
#      from the proxied origin, refused otherwise) and an attachment upload is stored.
#   5. Runs bin/backup.sh in the postgres container (it has pg_dump and bash) against 16 older backups and checks the
#      dump with pg_restore --list, the stored file in the files archive, and that 14 of each are kept, newest first.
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

echo "== unpack ${bundles[0]}"
tar -xzf "${bundles[0]}" -C "$work"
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
// store would not send a Secure cookie over plain http.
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
static final String BASE = "http://127.0.0.1:8080";
static final Map<String, String> PROXY = Map.of("X-Forwarded-Proto", "https", "X-Forwarded-Host", "req.example", "X-Forwarded-Port", "443");
static final HttpClient HTTP = HttpClient.newHttpClient();
static final Map<String, String> cookies = new LinkedHashMap<>();
static String lastSessionCookie = "";

static HttpResponse<String> send(String method, String path, HttpRequest.BodyPublisher body, String type) throws Exception {
    var b = HttpRequest.newBuilder(URI.create(BASE + path)).method(method, body).header("Content-Type", type);
    PROXY.forEach(b::header);
    if (!cookies.isEmpty()) b.header("Cookie", cookieHeader());
    if (cookies.containsKey("XSRF-TOKEN")) b.header("X-XSRF-TOKEN", cookies.get("XSRF-TOKEN"));
    var res = HTTP.send(b.build(), HttpResponse.BodyHandlers.ofString());
    for (String c : res.headers().allValues("Set-Cookie")) {
        String pair = c.split(";", 2)[0];
        cookies.put(pair.substring(0, pair.indexOf('=')), pair.substring(pair.indexOf('=') + 1));
        if (pair.startsWith("JSESSIONID=")) lastSessionCookie = c;
    }
    if (res.statusCode() != 200) throw new IllegalStateException(method + " " + path + " -> " + res.statusCode() + " " + res.body());
    return res;
}

static HttpResponse<String> json(String method, String path, String body) throws Exception {
    return send(method, path, HttpRequest.BodyPublishers.ofString(body), "application/json");
}

static String cookieHeader() {
    return String.join("; ", cookies.entrySet().stream().map(e -> e.getKey() + "=" + e.getValue()).toList());
}

static String first(String regex, String text) {
    var m = Pattern.compile(regex).matcher(text);
    if (!m.find()) throw new IllegalStateException("no " + regex + " in " + text);
    return m.group(1);
}

static int handshake(String origin, boolean proxied) {
    var b = HTTP.newWebSocketBuilder().header("Cookie", cookieHeader()).header("Origin", origin);
    if (proxied) PROXY.forEach(b::header);
    try {
        b.buildAsync(URI.create("ws://127.0.0.1:8080/ws"), new WebSocket.Listener() {}).join().abort();
        return 101;
    } catch (CompletionException e) {
        if (e.getCause() instanceof WebSocketHandshakeException h) return h.getResponse().statusCode();
        throw e;
    }
}

public static void main(String[] args) throws Exception {
    String adminPw = args[0], newPw = args[0] + "x9";
    json("GET", "/actuator/health", "");
    json("POST", "/api/auth/login", "{\"login\":\"admin\",\"password\":\"" + adminPw + "\"}");
    System.out.println("session cookie Secure behind the proxy: " + lastSessionCookie.contains("Secure"));
    json("POST", "/api/auth/password", "{\"current\":\"" + adminPw + "\",\"next\":\"" + newPw + "\"}");
    String project = first("\"id\":(\\d+)", json("GET", "/api/projects", "").body());
    String item = first("\"createdIds\":\\[(\\d+)", json("POST", "/api/projects/" + project + "/batch",
            "{\"creates\":[{\"type\":\"SCREEN\",\"values\":{\"name\":\"smoke\"}}]}").body());

    byte[] file = ("smoke attachment " + UUID.randomUUID()).getBytes(StandardCharsets.UTF_8);
    String boundary = "----smoke" + UUID.randomUUID();
    var part = new java.io.ByteArrayOutputStream();
    part.writeBytes(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"smoke.txt\"\r\n"
            + "Content-Type: text/plain\r\n\r\n").getBytes(StandardCharsets.UTF_8));
    part.writeBytes(file);
    part.writeBytes(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
    send("POST", "/api/items/" + item + "/attachments", HttpRequest.BodyPublishers.ofByteArray(part.toByteArray()),
            "multipart/form-data; boundary=" + boundary);
    System.out.println("uploaded blob: " + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(file)));

    System.out.println("ws https://req.example through the proxy: " + handshake("https://req.example", true));
    System.out.println("ws https://req.example without proxy headers: " + handshake("https://req.example", false));
    System.out.println("ws https://evil.example through the proxy: " + handshake("https://evil.example", true));
}
}
EOF
JAVAC="${JAVAC:-$(command -v javac || true)}"
[[ -n "$JAVAC" ]] || fail "no javac: set JAVAC or put a JDK 17+ on PATH"
"$JAVAC" --release 17 -d "$smoke" "$smoke/Health.java" "$smoke/Smoke.java"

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

echo "== TLS proxy headers and an upload"
out="$(podman exec "$POD-app" /req/runtime/bin/java -cp /smoke Smoke "$ADMIN_PW")" || fail "Smoke: $out"
echo "$out"
grep -qx 'session cookie Secure behind the proxy: true' <<<"$out" || fail "the session cookie is not Secure behind the proxy"
grep -qx 'ws https://req.example through the proxy: 101' <<<"$out" || fail "/ws refused the proxied origin"
grep -qx 'ws https://req.example without proxy headers: 403' <<<"$out" || fail "/ws took https://req.example without proxy headers"
grep -qx 'ws https://evil.example through the proxy: 403' <<<"$out" || fail "/ws took a foreign origin"
blob="$(sed -n 's/^uploaded blob: //p' <<<"$out")"
[[ -f "$app/data/files/${blob:0:2}/${blob:2:2}/$blob" ]] || fail "the upload is not in data/files"
[[ -d "$app/data/tmp" ]] || fail "data/tmp (spring.servlet.multipart.location) was not made"

echo "== bin/backup.sh (in $PG_IMAGE, through a symlink, from /tmp)"
for d in $(seq -w 1 16); do
  touch -t "202501${d}0100" "$backup/req-202501${d}-0100.dump" "$backup/req-202501${d}-0100-files.tar.gz"
done
touch -t 202501010000 "$backup/req-before-upgrade.dump" # a hand-made backup: not ours to delete
touch "$app/data/files/.upload-inflight.tmp"             # an upload being received: left out of the archive
podman exec -w /tmp -e BACKUP_DIR=/backup -e PG_BIN=/usr/lib/postgresql/16/bin -e PGHOST=127.0.0.1 -e PGUSER=req \
  -e PGDATABASE=req -e PGPASSFILE=/smoke/pgpass "$POD-db" \
  bash -c 'ln -sf /req/bin/backup.sh /usr/local/bin/req-backup && req-backup' || fail "backup.sh failed"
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
  echo "kept: ${#dumps[@]} dumps, ${#files[@]} files archives"
  (( ${#dumps[@]} == 14 && ${#files[@]} == 14 )) || exit 1
  for gone in 01 02 03; do [[ ! -e req-202501$gone-0100.dump && ! -e req-202501$gone-0100-files.tar.gz ]] || { echo "kept the old $gone"; exit 1; }; done
  [[ -e req-20250116-0100.dump && -e req-20250116-0100-files.tar.gz && -e req-before-upgrade.dump ]] || exit 1
  echo "oldest 3 of 16 earlier backups removed, newest kept, req-before-upgrade.dump untouched"
' || fail "backup checks"

echo "SMOKE OK"
