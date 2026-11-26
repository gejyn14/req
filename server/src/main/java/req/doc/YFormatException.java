package req.doc;

/** Bytes that are not a Yjs update or a y-websocket message this server reads. */
public class YFormatException extends IllegalArgumentException {
    YFormatException(String message) {
        super(message);
    }
}
