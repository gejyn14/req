package req.mcp;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Whether this server takes AI 연결 (MCP) at all: {@code req.mcp.enabled}, on unless the admin turns it off in
 * config/application.yml. Off, /mcp answers 403 to every token and nobody can make a new one; the tokens already made
 * stay, so they work again once it is back on, and their owners can still remove them.
 */
@Component
public class McpSettings {

    private volatile boolean enabled;

    McpSettings(@Value("${req.mcp.enabled:true}") boolean enabled) {
        this.enabled = enabled;
    }

    public boolean enabled() {
        return enabled;
    }

    /** Tests turn it off and on without a context of their own. */
    void enabled(boolean on) {
        this.enabled = on;
    }

    static final String OFF = "관리자가 이 서버의 AI 연결(MCP)을 껐습니다.";
}
