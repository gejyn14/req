package req.mcp;

import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.server.ServletServerHttpRequest;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.util.WebUtils;
import req.auth.UserPrincipal;
import req.config.WebConfig;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/**
 * AI 연결: the Model Context Protocol over Streamable HTTP in its stateless form. {@code POST /mcp} takes one JSON-RPC 2.0
 * message (or a batch, which 2025-03-26 allows) and answers it as {@code application/json}; a notification or a response
 * gets 202 and no body; no {@code Mcp-Session-Id} is issued and there is no stream, so GET and DELETE are 405.
 *
 * <p>Only {@code Authorization: Bearer <token>} signs a request in ({@link McpTokenService}); the session cookie is never
 * read (SecurityConfig gives /mcp a chain of its own, without CSRF or a session). The request then runs as the token's
 * user, so every tool goes through the services the screens use, with their permission checks ({@link McpTools}).
 * An {@code Origin} header, which only a browser sends, must be this server's own or one of
 * {@code req.mcp.allowed-origins}: a page elsewhere cannot drive it (DNS rebinding).
 */
@RestController
public class McpController {

    /** Newest first: an {@code initialize} asking for another gets the first. */
    static final List<String> VERSIONS = List.of("2025-11-25", "2025-06-18", "2025-03-26");

    static final int PARSE_ERROR = -32700;
    static final int INVALID_REQUEST = -32600;
    static final int METHOD_NOT_FOUND = -32601;
    static final int INVALID_PARAMS = -32602;
    static final int INTERNAL_ERROR = -32603;
    /** Messages one batch may hold. */
    static final int MAX_BATCH = 20;
    /** The largest message: far above a create with a long text (a RICH_TEXT value is at most 256 KB). */
    static final int MAX_BODY = 4 * 1024 * 1024;

    private static final Logger log = LoggerFactory.getLogger(McpController.class);

    private final McpTokenService tokens;
    private final McpTools tools;
    private final McpSettings settings;
    private final JsonMapper json;
    private final String version;
    private final Set<String> allowedOrigins;

    McpController(McpTokenService tokens, McpTools tools, McpSettings settings, JsonMapper json, WebConfig.BuildId build,
            @Value("${req.mcp.allowed-origins:}") List<String> allowedOrigins) {
        this.tokens = tokens;
        this.tools = tools;
        this.settings = settings;
        this.json = json;
        this.version = build.value();
        this.allowedOrigins = Set.copyOf(allowedOrigins.stream().map(String::strip).filter(s -> !s.isEmpty()).toList());
    }

    @PostMapping("/mcp")
    ResponseEntity<Object> post(HttpServletRequest req) throws java.io.IOException {
        String origin = req.getHeader(HttpHeaders.ORIGIN);
        if (origin != null && !allowedOrigins.contains(origin) && !WebUtils.isSameOrigin(new ServletServerHttpRequest(req))) {
            return error(HttpStatus.FORBIDDEN, "이 주소의 웹 페이지에서는 AI 연결을 쓸 수 없습니다.");
        }
        if (!settings.enabled()) return error(HttpStatus.FORBIDDEN, McpSettings.OFF);
        Optional<UserPrincipal> user = tokens.authenticate(bearer(req.getHeader(HttpHeaders.AUTHORIZATION)));
        if (user.isEmpty()) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).header(HttpHeaders.WWW_AUTHENTICATE, "Bearer realm=\"req\", error=\"invalid_token\"")
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(failure(null, INVALID_REQUEST, "토큰이 없거나 맞지 않습니다. 요구사항 관리의 내 계정 → AI 연결에서 토큰을 새로 만들어 연결하세요."));
        }
        if (user.get().mustChangePassword()) return error(HttpStatus.FORBIDDEN, "비밀번호를 바꿔야 합니다. 요구사항 관리에 로그인해 비밀번호를 바꾼 뒤 다시 하세요.");
        String asked = req.getHeader("MCP-Protocol-Version");
        if (asked != null && !VERSIONS.contains(asked)) {
            return error(HttpStatus.BAD_REQUEST, "지원하지 않는 MCP 버전입니다: " + asked + ". 지원: " + String.join(", ", VERSIONS));
        }
        // read only once signed in, and only so much: a stranger's endless body never reaches memory
        byte[] body = req.getInputStream().readNBytes(MAX_BODY + 1);
        if (body.length > MAX_BODY) return error(HttpStatus.CONTENT_TOO_LARGE, "요청이 너무 큽니다. " + MAX_BODY / 1024 / 1024 + "MB까지 보냅니다.");
        Object message;
        try {
            message = body.length == 0 ? null : json.readValue(body, Object.class);
        } catch (JacksonException e) {
            return ResponseEntity.badRequest().contentType(MediaType.APPLICATION_JSON).body(failure(null, PARSE_ERROR, "Parse error"));
        }
        McpTools.Context ctx = new McpTools.Context(user.get(), baseUrl(req));
        if (message instanceof List<?> batch) {
            if (batch.isEmpty() || batch.size() > MAX_BATCH) return ok(failure(null, INVALID_REQUEST, "Invalid Request: a batch holds 1 to " + MAX_BATCH + " messages"));
            List<Object> answers = new ArrayList<>();
            for (Object m : batch) {
                Map<String, Object> a = handle(ctx, m);
                if (a != null) answers.add(a);
            }
            return answers.isEmpty() ? ResponseEntity.accepted().build() : ok(answers);
        }
        Map<String, Object> answer = handle(ctx, message);
        return answer == null ? ResponseEntity.accepted().build() : ok(answer);
    }

    @RequestMapping(path = "/mcp", method = {RequestMethod.GET, RequestMethod.DELETE, RequestMethod.PUT, RequestMethod.PATCH})
    ResponseEntity<Object> other() {
        return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED).header(HttpHeaders.ALLOW, "POST").contentType(MediaType.APPLICATION_JSON)
                .body(failure(null, INVALID_REQUEST, "이 서버는 POST만 받습니다. 세션과 스트림은 쓰지 않습니다."));
    }

    /** One message; null when it needs no answer (a notification, or a response to a request we never send). */
    private Map<String, Object> handle(McpTools.Context ctx, Object raw) {
        if (!(raw instanceof Map<?, ?> m) || !"2.0".equals(m.get("jsonrpc"))) return failure(idOf(raw), INVALID_REQUEST, "Invalid Request");
        Object id = m.get("id");
        Object method = m.get("method");
        if (method == null) {
            if (m.containsKey("result") || m.containsKey("error")) return null;
            return failure(id, INVALID_REQUEST, "Invalid Request");
        }
        if (!(method instanceof String name)) return failure(id, INVALID_REQUEST, "Invalid Request");
        boolean notification = !m.containsKey("id");
        if (notification) return null; // notifications/initialized, notifications/cancelled, …: nothing to do
        if (!(id instanceof String || id instanceof Number)) return failure(null, INVALID_REQUEST, "Invalid Request: id");
        Map<?, ?> params = m.get("params") instanceof Map<?, ?> p ? p : Map.of();
        try {
            return switch (name) {
                case "initialize" -> success(id, initialize(params));
                case "ping" -> success(id, Map.of());
                case "tools/list" -> success(id, Map.of("tools", tools.definitions()));
                case "tools/call" -> {
                    if (!(params.get("name") instanceof String tool) || !tools.has(tool)) {
                        yield failure(id, INVALID_PARAMS, "Unknown tool: " + params.get("name"));
                    }
                    Map<?, ?> args = params.get("arguments") instanceof Map<?, ?> a ? a : Map.of();
                    yield success(id, tools.call(ctx, tool, args));
                }
                default -> failure(id, METHOD_NOT_FOUND, "Method not found: " + name);
            };
        } catch (RuntimeException e) {
            log.error("MCP {} failed", name, e);
            return failure(id, INTERNAL_ERROR, "서버 오류가 났습니다. 잠시 뒤 다시 해 보세요.");
        }
    }

    private Map<String, Object> initialize(Map<?, ?> params) {
        Object asked = params.get("protocolVersion");
        var out = new LinkedHashMap<String, Object>();
        out.put("protocolVersion", asked instanceof String s && VERSIONS.contains(s) ? s : VERSIONS.getFirst());
        out.put("capabilities", Map.of("tools", Map.of("listChanged", false)));
        out.put("serverInfo", Map.of("name", "req", "title", "요구사항 관리", "version", version));
        out.put("instructions", McpTools.INSTRUCTIONS);
        return out;
    }

    private static Object idOf(Object raw) {
        return raw instanceof Map<?, ?> m && (m.get("id") instanceof String || m.get("id") instanceof Number) ? m.get("id") : null;
    }

    static String bearer(String header) {
        if (header == null) return null;
        String h = header.strip();
        return h.regionMatches(true, 0, "Bearer ", 0, 7) ? h.substring(7).strip() : null;
    }

    /** This server as the client called it (through the TLS proxy's X-Forwarded-* when there is one), for links to items. */
    private static String baseUrl(HttpServletRequest req) {
        return org.springframework.web.servlet.support.ServletUriComponentsBuilder.fromContextPath(req).build().toUriString();
    }

    private static Map<String, Object> success(Object id, Object result) {
        var out = new LinkedHashMap<String, Object>();
        out.put("jsonrpc", "2.0");
        out.put("id", id);
        out.put("result", result);
        return out;
    }

    private static Map<String, Object> failure(Object id, int code, String message) {
        var out = new LinkedHashMap<String, Object>();
        out.put("jsonrpc", "2.0");
        out.put("id", id);
        out.put("error", Map.of("code", code, "message", message));
        return out;
    }

    private static ResponseEntity<Object> ok(Object body) {
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(body);
    }

    private static ResponseEntity<Object> error(HttpStatus status, String message) {
        return ResponseEntity.status(status).contentType(MediaType.APPLICATION_JSON).body(failure(null, INVALID_REQUEST, message));
    }
}
