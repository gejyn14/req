package req.doc;

/**
 * Reads a Yjs update (format v1, the one Y.encodeStateAsUpdate and the doc's update event give) without applying it:
 * which clocks of which clients it holds, and which it deletes. It follows yjs 13.6 {@code readClientsStructRefs} and
 * {@code readDeleteSet}, skipping content it only needs the length of. Nothing is merged; the bytes are stored and sent
 * on as they came.
 */
public final class YUpdate {

    private static final int BITS5 = 0x1f;
    private static final int BIT6 = 0x20;
    private static final int BIT7 = 0x40;
    private static final int BIT8 = 0x80;
    private static final int GC = 0;
    private static final int SKIP = 10;
    private static final int MAX_DEPTH = 100;
    /** Type refs of ContentType that carry a node name: YXmlElement and YXmlHook. */
    private static final int XML_ELEMENT = 3;
    private static final int XML_HOOK = 5;
    private static final int TYPE_REFS = 7;

    private YUpdate() {}

    /** @throws YFormatException when the bytes are not one whole update */
    public static Coverage read(byte[] update) {
        YReader r = new YReader(update);
        Coverage c = new Coverage();
        int clients = r.count();
        for (int i = 0; i < clients; i++) {
            int structs = r.count();
            long client = r.varUint();
            long clock = r.varUint();
            for (int j = 0; j < structs; j++) {
                int info = r.uint8();
                boolean skip = (info & BITS5) == SKIP;
                long length = skip || (info & BITS5) == GC ? r.varUint() : item(r, info);
                if (length > (1L << 53) - clock) throw new YFormatException("clock out of range");
                if (!skip) c.addStruct(client, clock, clock + length);
                clock += length;
            }
        }
        int deleting = r.count();
        for (int i = 0; i < deleting; i++) {
            long client = r.varUint();
            int n = r.count();
            for (int j = 0; j < n; j++) {
                long clock = r.varUint();
                long len = r.varUint();
                if (len > (1L << 53) - clock) throw new YFormatException("clock out of range");
                c.addDelete(client, clock, clock + len);
            }
        }
        if (r.hasMore()) throw new YFormatException("bytes after the update");
        return c;
    }

    /** Reads an item's origins, parent and content; its length. */
    private static long item(YReader r, int info) {
        if ((info & BIT8) != 0) {
            r.varUint();
            r.varUint();
        }
        if ((info & BIT7) != 0) {
            r.varUint();
            r.varUint();
        }
        if ((info & (BIT7 | BIT8)) == 0) {
            if (r.varUint() == 1) r.skipVarBytes(); // a root type, by its key
            else {
                r.varUint(); // the parent item's id
                r.varUint();
            }
            if ((info & BIT6) != 0) r.skipVarBytes(); // the map key
        }
        return content(r, info & BITS5);
    }

    private static long content(YReader r, int ref) {
        switch (ref) {
            case 1: // ContentDeleted
                return r.varUint();
            case 2: { // ContentJSON, legacy
                int n = r.count();
                for (int i = 0; i < n; i++) r.skipVarBytes();
                return n;
            }
            case 3: // ContentBinary
                r.skipVarBytes();
                return 1;
            case 4: // ContentString: its length is in UTF-16 units, as JavaScript counts a string
                return r.varString().length();
            case 5: // ContentEmbed
                r.skipVarBytes();
                return 1;
            case 6: // ContentFormat: key, value
                r.skipVarBytes();
                r.skipVarBytes();
                return 1;
            case 7: { // ContentType
                long typeRef = r.varUint();
                if (typeRef >= TYPE_REFS) throw new YFormatException("unknown type ref " + typeRef);
                if (typeRef == XML_ELEMENT || typeRef == XML_HOOK) r.skipVarBytes();
                return 1;
            }
            case 8: { // ContentAny
                int n = r.count();
                for (int i = 0; i < n; i++) skipAny(r, 0);
                return n;
            }
            case 9: // ContentDoc: guid, options
                r.skipVarBytes();
                skipAny(r, 0);
                return 1;
            default:
                throw new YFormatException("unknown content " + ref);
        }
    }

    /** lib0 readAny, by its tag (127 down to 116). */
    static void skipAny(YReader r, int depth) {
        if (depth > MAX_DEPTH) throw new YFormatException("value nested too deep");
        int tag = r.uint8();
        switch (tag) {
            case 127, 126, 121, 120 -> { } // undefined, null, false, true
            case 125 -> r.varInt();
            case 124 -> r.skip(4);
            case 123, 122 -> r.skip(8);
            case 119, 116 -> r.skipVarBytes(); // string, Uint8Array
            case 118 -> {
                int n = r.count();
                for (int i = 0; i < n; i++) {
                    r.skipVarBytes();
                    skipAny(r, depth + 1);
                }
            }
            case 117 -> {
                int n = r.count();
                for (int i = 0; i < n; i++) skipAny(r, depth + 1);
            }
            default -> throw new YFormatException("unknown value tag " + tag);
        }
    }
}
