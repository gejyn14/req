package req.mcp;

import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;

/** A signed-in person's own MCP tokens (내 계정 → AI 연결), for every role: what they may do through one is what they may do here. */
@RestController
public class McpTokenController {

    record NewToken(String name) {}

    private final McpTokenService tokens;
    private final McpSettings settings;

    McpTokenController(McpTokenService tokens, McpSettings settings) {
        this.tokens = tokens;
        this.settings = settings;
    }

    @GetMapping("/api/mcp/tokens")
    Map<String, Object> list(UserPrincipal u) {
        var out = new LinkedHashMap<String, Object>();
        out.put("enabled", settings.enabled());
        out.put("tokens", tokens.list(u));
        return out;
    }

    @PostMapping("/api/mcp/tokens")
    Map<String, Object> create(UserPrincipal u, @RequestBody NewToken body, HttpServletRequest req) {
        McpTokenService.Made made = tokens.create(u, body == null ? null : body.name(), req.getRemoteAddr());
        var out = new LinkedHashMap<String, Object>();
        out.put("token", made.token());
        out.put("view", made.view());
        return out;
    }

    @DeleteMapping("/api/mcp/tokens/{id}")
    Map<String, Object> revoke(UserPrincipal u, @PathVariable long id, HttpServletRequest req) {
        tokens.revoke(u, id, req.getRemoteAddr());
        return Map.of("ok", true);
    }
}
