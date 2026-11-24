package req.attachment;

import java.nio.charset.StandardCharsets;

/**
 * The Content-Disposition of a served attachment: {@code inline|attachment; filename="<ascii fallback>";
 * filename*=UTF-8''<RFC 5987 percent-encoding>}. Browsers take the UTF-8 name; the fallback keeps printable ASCII and
 * puts {@code _} for everything else (and for {@code "} and {@code \}).
 */
public final class ContentDisposition {

    private static final char[] HEX = "0123456789ABCDEF".toCharArray();

    private ContentDisposition() {}

    public static String header(String fileName, boolean inline) {
        return (inline ? "inline" : "attachment") + "; filename=\"" + fallback(fileName) + "\"; filename*=UTF-8''" + encode(fileName);
    }

    private static String fallback(String name) {
        var sb = new StringBuilder();
        name.codePoints().forEach(c -> sb.append(c >= 0x20 && c < 0x7f && c != '"' && c != '\\' ? (char) c : '_'));
        return sb.toString();
    }

    /** RFC 5987 attr-char stays; every other byte of the UTF-8 form becomes %XX. */
    private static String encode(String name) {
        var sb = new StringBuilder();
        for (byte b : name.getBytes(StandardCharsets.UTF_8)) {
            int c = b & 0xff;
            if (attrChar(c)) {
                sb.append((char) c);
            } else {
                sb.append('%').append(HEX[c >> 4]).append(HEX[c & 0xf]);
            }
        }
        return sb.toString();
    }

    private static boolean attrChar(int c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || "!#$&+-.^_`|~".indexOf(c) >= 0;
    }
}
