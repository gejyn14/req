package req.common;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.zip.Deflater;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.json.JsonMapper;

/**
 * A JSON answer, gzip-compressed once for every request that shares it ({@link SharedReads}). At the fastest level: a
 * 50,000-row list (25 MB of JSON) takes 47 ms for 1.2 MB, where the default level takes 106 ms for 1.0 MB, and a crowd
 * of loads waits for two of these.
 */
public record GzipJson(byte[] gzip) {

    public static GzipJson of(JsonMapper json, Object value) {
        var bytes = new ByteArrayOutputStream(64 * 1024);
        try (var out = new GZIPOutputStream(bytes, 64 * 1024) {
            {
                def.setLevel(Deflater.BEST_SPEED);
            }
        }) {
            json.writeValue(out, value);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return new GzipJson(bytes.toByteArray());
    }

    /** The JSON itself, for a client that does not take gzip. */
    public byte[] plain() {
        try (var in = new GZIPInputStream(new ByteArrayInputStream(gzip))) {
            return in.readAllBytes();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** 200 with the JSON, gzip-encoded when {@code acceptEncoding} takes gzip. */
    public ResponseEntity<byte[]> response(String acceptEncoding) {
        var ok = ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).header(HttpHeaders.VARY, HttpHeaders.ACCEPT_ENCODING);
        return takesGzip(acceptEncoding) ? ok.header(HttpHeaders.CONTENT_ENCODING, "gzip").body(gzip) : ok.body(plain());
    }

    /** Whether an Accept-Encoding header names gzip with a weight above 0. */
    static boolean takesGzip(String encodings) {
        if (encodings == null) return false;
        for (String part : encodings.split(",")) {
            String[] p = part.split(";");
            if (!p[0].strip().equalsIgnoreCase("gzip")) continue;
            boolean refused = false;
            for (int i = 1; i < p.length; i++) {
                String q = p[i].strip();
                if (q.startsWith("q=")) {
                    try {
                        refused = Double.parseDouble(q.substring(2)) <= 0;
                    } catch (NumberFormatException e) {
                        refused = true;
                    }
                }
            }
            if (!refused) return true;
        }
        return false;
    }
}
