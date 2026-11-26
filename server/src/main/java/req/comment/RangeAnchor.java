package req.comment;

import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import req.common.ApiException;
import tools.jackson.databind.JsonNode;

/**
 * Where a thread on a text range of the item's co-edited document sits. {@code start} and {@code end} are Yjs relative
 * positions the browser encoded (tied to the first and the last character of the range), kept as base64 and never
 * decoded here: the server holds no Yjs (spec §6.8). They move when the words are written again elsewhere in the
 * document ({@link CommentService#moveAnchor}). {@code quote}: the words when the thread was made, never changed, so a
 * thread whose words were deleted still says what it was about.
 */
public record RangeAnchor(String kind, String start, String end, String quote) {

    public static final String RANGE = "range";
    public static final int MAX_POSITION = 256;
    public static final int MAX_QUOTE = 200;
    private static final Set<String> KEYS = Set.of("kind", "start", "end", "quote");
    private static final Pattern BASE64 = Pattern.compile("(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?");

    /** An anchor as the request gave it: exactly these four keys, or 400 INVALID_ANCHOR. */
    static RangeAnchor parse(JsonNode n) {
        if (n == null || !n.isObject() || !KEYS.equals(Set.copyOf(n.propertyNames()))) throw invalid("문서 위치는 kind, start, end, quote로 줍니다.");
        if (!n.path("kind").isString() || !RANGE.equals(n.path("kind").asString())) throw invalid("문서 위치의 kind는 range입니다.");
        String start = position(n.path("start"));
        String end = position(n.path("end"));
        JsonNode q = n.path("quote");
        String quote = q.isString() ? q.asString() : "";
        int len = quote.codePointCount(0, quote.length());
        if (quote.isBlank() || len > MAX_QUOTE) throw invalid("고른 글은 1자에서 200자까지입니다.");
        return new RangeAnchor(RANGE, start, end, quote);
    }

    /** Whether both point at the same place; the quote is not compared. */
    boolean samePlace(RangeAnchor o) {
        return start.equals(o.start) && end.equals(o.end);
    }

    private static String position(JsonNode n) {
        String s = n.isString() ? n.asString() : "";
        if (s.length() < 4 || s.length() > MAX_POSITION || !BASE64.matcher(s).matches()) throw invalid("문서 위치가 올바르지 않습니다.");
        return s;
    }

    static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ANCHOR", message);
    }
}
