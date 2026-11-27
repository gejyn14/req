package req.doc;

import java.time.Instant;
import java.util.Map;
import org.springframework.stereotype.Service;
import req.template.RichText;

/**
 * Documents a 현행 분석 import writes: the server makes the Yjs update itself ({@link YDocEncoder}) from the editor's JSON
 * the browser read out of the markdown, and stores it through the document's room, so anyone with the document open
 * sees it at once.
 */
@Service
public class DocImports {

    /** The Y.XmlFragment the editor keeps the document in (web/src/doc/readable.ts FIELD). */
    static final String FRAGMENT = "default";

    /** {@code head}: the last update stored; {@code blank}: the readable copy holds no text (nobody wrote in it). */
    public record State(long head, boolean blank) {}

    private final DocService docs;
    private final DocRooms rooms;

    DocImports(DocService docs, DocRooms rooms) {
        this.docs = docs;
        this.rooms = rooms;
    }

    /** The document's state, its row made when it had none. Empty when the item has no document. */
    public java.util.Optional<State> state(long itemId) {
        return docs.documentOf(itemId).map(f -> {
            docs.ensure(itemId);
            return new State(docs.stored(itemId).head(), docs.readableText(itemId).isBlank());
        });
    }

    /**
     * Replaces everything in the document with {@code doc} (ProseMirror JSON, normalized by the editor's schema) as one
     * update, and stores its readable copy with {@code markdown}. Returns the update's seq. The readable copy, its history
     * row ({@code cause}) and #chips are written in a transaction of their own after the update is stored.
     */
    public long replace(long itemId, Map<String, Object> doc, String markdown, long userId, String cause, Instant at) {
        Map<String, Object> value = RichText.document(doc);
        DocRepository.Facts facts = docs.requireDocument(itemId);
        docs.ensure(itemId);
        long seq = rooms.writeServer(facts, userId, (structs, client) -> YDocEncoder.replace(client, FRAGMENT, doc, structs));
        docs.saveImported(itemId, facts.projectId(), seq, value, markdown, userId, cause, at);
        return seq;
    }

    /** Whether the document, as of update {@code head} (its latest), holds {@code doc} already. */
    public boolean holds(long itemId, long head, Map<String, Object> doc) {
        return docs.readableIs(itemId, head, RichText.document(doc).get("doc"));
    }

    /** {@code doc} as a whole Yjs state of its own (what a named version keeps), as client {@code client}. */
    public static byte[] state(Map<String, Object> doc, long client) {
        return YDocEncoder.fill(client, FRAGMENT, doc);
    }
}
