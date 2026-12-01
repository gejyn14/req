package req.support;

import java.io.ByteArrayOutputStream;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.net.http.WebSocketHandshakeException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletionException;
import java.util.concurrent.TimeUnit;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** A cookie-keeping HTTP client against the random-port server, sending the CSRF header like the SPA does. */
public class TestSession {

    private final String base;
    private final JsonMapper json;
    private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
    /** A request the server never answers fails the test here instead of holding the whole run (it once held one 4 h). */
    private static final Duration LIMIT = Duration.ofMinutes(2);
    private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).connectTimeout(Duration.ofSeconds(10)).build();

    public TestSession(int port, JsonMapper json) {
        this.base = "http://localhost:" + port;
        this.json = json;
    }

    public TestResponse get(String path) {
        return send("GET", path, null, "application/json", true);
    }

    /** A GET with extra request headers; the body is left as the server sent it (a gzip body is not parsed). */
    public TestResponse get(String path, Map<String, String> headers) {
        var req = HttpRequest.newBuilder(URI.create(base + path)).timeout(LIMIT).GET().header("Accept", "application/json, */*");
        headers.forEach(req::header);
        try {
            HttpResponse<byte[]> res = client.send(req.build(), HttpResponse.BodyHandlers.ofByteArray());
            return new TestResponse(res.statusCode(), parse(res.body()), res.body(), res.headers());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        } catch (java.io.IOException e) {
            throw new IllegalStateException(e);
        }
    }

    /** A JSON POST whose response body is read as it comes (close the stream to walk away from a download). */
    public HttpResponse<java.io.InputStream> postForStream(String path, Object body) {
        try {
            if (xsrfToken() == null) {
                client.send(HttpRequest.newBuilder(URI.create(base + "/actuator/health")).timeout(LIMIT).GET().build(), HttpResponse.BodyHandlers.discarding());
            }
            var req = HttpRequest.newBuilder(URI.create(base + path)).timeout(LIMIT).POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)))
                    .header("Content-Type", "application/json").header("X-XSRF-TOKEN", xsrfToken());
            return client.send(req.build(), HttpResponse.BodyHandlers.ofInputStream());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        } catch (java.io.IOException e) {
            throw new IllegalStateException(e);
        }
    }

    public TestResponse post(String path, Object body) {
        return send("POST", path, body, "application/json", true);
    }

    public TestResponse put(String path, Object body) {
        return send("PUT", path, body, "application/json", true);
    }

    public TestResponse patch(String path, Object body) {
        return send("PATCH", path, body, "application/json", true);
    }

    public TestResponse delete(String path, Object body) {
        return send("DELETE", path, body, "application/json", true);
    }

    /** A POST that deliberately leaves out the X-XSRF-TOKEN header. */
    public TestResponse postWithoutCsrf(String path, Object body) {
        return send("POST", path, body, "application/json", false);
    }

    /** Multipart upload of one file part. */
    public TestResponse upload(String path, String partName, String fileName, byte[] content) {
        String boundary = "----req" + UUID.randomUUID();
        var out = new ByteArrayOutputStream();
        String head = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + partName + "\"; filename=\""
                + fileName + "\"\r\nContent-Type: application/octet-stream\r\n\r\n";
        out.writeBytes(head.getBytes(StandardCharsets.UTF_8));
        out.writeBytes(content);
        out.writeBytes(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
        return exchange("POST", path, HttpRequest.BodyPublishers.ofByteArray(out.toByteArray()),
                "multipart/form-data; boundary=" + boundary, true);
    }

    /** One part of a multipart upload; without a file name it is a plain field. */
    public record Part(String name, String fileName, byte[] content) {}

    public TestResponse upload(String path, List<Part> parts) {
        String boundary = "----req" + UUID.randomUUID();
        var out = new ByteArrayOutputStream();
        for (Part part : parts) {
            String head = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + part.name() + "\""
                    + (part.fileName() == null ? "\r\n\r\n" : "; filename=\"" + part.fileName() + "\"\r\nContent-Type: application/octet-stream\r\n\r\n");
            out.writeBytes(head.getBytes(StandardCharsets.UTF_8));
            out.writeBytes(part.content());
            out.writeBytes("\r\n".getBytes(StandardCharsets.UTF_8));
        }
        out.writeBytes(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
        return exchange("POST", path, HttpRequest.BodyPublishers.ofByteArray(out.toByteArray()),
                "multipart/form-data; boundary=" + boundary, true);
    }

    private TestResponse send(String method, String path, Object body, String contentType, boolean csrf) {
        HttpRequest.BodyPublisher publisher = body == null
                ? HttpRequest.BodyPublishers.noBody()
                : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body));
        return exchange(method, path, publisher, contentType, csrf);
    }

    private TestResponse exchange(String method, String path, HttpRequest.BodyPublisher publisher, String contentType,
            boolean csrf) {
        try {
            if (csrf && xsrfToken() == null) {
                // The server issues the XSRF-TOKEN cookie on any response.
                client.send(HttpRequest.newBuilder(URI.create(base + "/actuator/health")).timeout(LIMIT).GET().build(),
                        HttpResponse.BodyHandlers.discarding());
            }
            var req = HttpRequest.newBuilder(URI.create(base + path)).timeout(LIMIT).method(method, publisher)
                    .header("Content-Type", contentType).header("Accept", "application/json, */*");
            String token = csrf ? xsrfToken() : null;
            if (token != null) req.header("X-XSRF-TOKEN", token);
            HttpResponse<byte[]> res = client.send(req.build(), HttpResponse.BodyHandlers.ofByteArray());
            return new TestResponse(res.statusCode(), parse(res.body()), res.body(), res.headers());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        } catch (java.io.IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private JsonNode parse(byte[] body) {
        if (body.length == 0 || (body[0] != '{' && body[0] != '[')) return json.missingNode();
        try {
            return json.readTree(body);
        } catch (RuntimeException e) {
            return json.missingNode();
        }
    }

    private String xsrfToken() {
        return cookies.getCookieStore().getCookies().stream()
                .filter(c -> c.getName().equals("XSRF-TOKEN")).map(HttpCookie::getValue).findFirst().orElse(null);
    }

    /** A WebSocket on /ws carrying this session's cookies. */
    public TestWs ws() {
        return ws(Map.of());
    }

    public TestWs ws(Map<String, String> headers) {
        TestWs ws = new TestWs(json);
        ws.attach(wsBuilder(headers).buildAsync(wsUri(), ws.listener()).orTimeout(10, TimeUnit.SECONDS).join());
        return ws;
    }

    /** The HTTP status of a /ws handshake with these extra headers: 101 when it succeeds (the socket is closed again). */
    public int wsHandshakeStatus(Map<String, String> headers) {
        TestWs ws = new TestWs(json);
        try {
            WebSocket socket = wsBuilder(headers).buildAsync(wsUri(), ws.listener()).orTimeout(10, TimeUnit.SECONDS).join();
            socket.abort();
            return 101;
        } catch (CompletionException e) {
            if (e.getCause() instanceof WebSocketHandshakeException h) return h.getResponse().statusCode();
            throw e;
        }
    }

    /** A socket on /ws/doc/{itemId} carrying this session's cookies. */
    public TestDocWs docWs(long itemId) {
        TestDocWs ws = new TestDocWs();
        URI uri = URI.create(base.replace("http://", "ws://") + "/ws/doc/" + itemId);
        ws.attach(wsBuilder(Map.of()).buildAsync(uri, ws.listener()).orTimeout(10, TimeUnit.SECONDS).join());
        return ws;
    }

    private WebSocket.Builder wsBuilder(Map<String, String> headers) {
        WebSocket.Builder b = client.newWebSocketBuilder();
        headers.forEach(b::header);
        return b;
    }

    private URI wsUri() {
        return URI.create(base.replace("http://", "ws://") + "/ws");
    }

    public Map<String, String> cookieValues() {
        var m = new java.util.LinkedHashMap<String, String>();
        cookies.getCookieStore().getCookies().forEach(c -> m.put(c.getName(), c.getValue()));
        return m;
    }
}
