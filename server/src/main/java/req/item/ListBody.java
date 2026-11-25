package req.item;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.zip.Deflater;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;
import tools.jackson.databind.json.JsonMapper;

/**
 * A list's JSON, gzip-compressed once for every load that shares it. At the fastest level: a 50,000-row list (25 MB of
 * JSON) takes 47 ms for 1.2 MB, where the default level takes 106 ms for 1.0 MB, and a crowd of loads waits for two
 * of these.
 */
record ListBody(byte[] gzip) {

    static ListBody of(JsonMapper json, ListPayload payload) {
        var bytes = new ByteArrayOutputStream(64 * 1024);
        try (var out = new GZIPOutputStream(bytes, 64 * 1024) {
            {
                def.setLevel(Deflater.BEST_SPEED);
            }
        }) {
            json.writeValue(out, payload);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return new ListBody(bytes.toByteArray());
    }

    /** The JSON itself, for a client that does not take gzip. */
    byte[] plain() {
        try (var in = new GZIPInputStream(new ByteArrayInputStream(gzip))) {
            return in.readAllBytes();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
