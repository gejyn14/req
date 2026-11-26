package req.doc;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** lib0's decoding over a byte array: every read checks the bytes are there, and a number past 2^53 is refused as lib0 refuses it. */
final class YReader {

    private static final long MAX_SAFE_INTEGER = (1L << 53) - 1;

    private final byte[] bytes;
    private int pos;

    YReader(byte[] bytes) {
        this.bytes = bytes;
    }

    boolean hasMore() {
        return pos < bytes.length;
    }

    int remaining() {
        return bytes.length - pos;
    }

    int uint8() {
        if (pos >= bytes.length) throw new YFormatException("unexpected end");
        return bytes[pos++] & 0xff;
    }

    long varUint() {
        long num = 0;
        long mult = 1;
        while (true) {
            int r = uint8();
            num += (r & 0x7f) * mult;
            if (r < 0x80) {
                if (num > MAX_SAFE_INTEGER) throw new YFormatException("integer out of range");
                return num;
            }
            mult *= 128;
            if (num > MAX_SAFE_INTEGER || mult > (1L << 56)) throw new YFormatException("integer out of range");
        }
    }

    /** A count of things that each take at least one byte: never more than the bytes left. */
    int count() {
        long n = varUint();
        if (n > remaining()) throw new YFormatException("count past the end");
        return (int) n;
    }

    void varInt() {
        int r = uint8();
        long num = r & 0x3f;
        long mult = 64;
        if ((r & 0x80) == 0) return;
        while (true) {
            r = uint8();
            num += (r & 0x7f) * mult;
            if (r < 0x80) return;
            mult *= 128;
            if (num > MAX_SAFE_INTEGER || mult > (1L << 56)) throw new YFormatException("integer out of range");
        }
    }

    byte[] varBytes() {
        int len = length();
        byte[] out = Arrays.copyOfRange(bytes, pos, pos + len);
        pos += len;
        return out;
    }

    void skipVarBytes() {
        int len = length();
        pos += len;
    }

    String varString() {
        int len = length();
        String s = new String(bytes, pos, len, StandardCharsets.UTF_8);
        pos += len;
        return s;
    }

    void skip(int n) {
        if (n > remaining()) throw new YFormatException("unexpected end");
        pos += n;
    }

    private int length() {
        long len = varUint();
        if (len > remaining()) throw new YFormatException("length past the end");
        return (int) len;
    }
}
