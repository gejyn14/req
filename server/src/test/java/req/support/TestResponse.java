package req.support;

import java.net.http.HttpHeaders;
import tools.jackson.databind.JsonNode;

/** Result of a TestSession call. {@code json} is a missing node when the body is empty or not JSON. */
public record TestResponse(int status, JsonNode json, byte[] body, HttpHeaders headers) {

    public String header(String name) {
        return headers.firstValue(name).orElse("");
    }
}
