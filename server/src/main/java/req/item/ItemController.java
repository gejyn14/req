package req.item;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.attachment.AttachmentService;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.link.LinkService;
import req.meta.ItemType;
import req.template.TemplateService;
import tools.jackson.databind.json.JsonMapper;

/**
 * Items over REST. Loads of one list that overlap (every viewer of a list loads it again on a {@code reload}) share
 * one read and one gzip of its JSON ({@link SharedReads}); the 휴지통 is written by Jackson straight to the response
 * (gzip through server.compression). The grid sends its batches over the WebSocket; the REST batch is for tests and
 * the import.
 */
@RestController
public class ItemController {

    private final ItemService items;
    private final HistoryService history;
    private final TemplateService templates;
    private final LinkService links;
    private final CommentService comments;
    private final AttachmentService attachments;
    private final JsonMapper json;
    private final SharedReads<ListKey, ListBody> loads = new SharedReads<>();

    private record ListKey(long project, ItemType type, Long parent) {}

    public ItemController(ItemService items, HistoryService history, TemplateService templates, LinkService links, CommentService comments,
            AttachmentService attachments, JsonMapper json) {
        this.items = items;
        this.history = history;
        this.templates = templates;
        this.links = links;
        this.comments = comments;
        this.attachments = attachments;
        this.json = json;
    }

    /** {@code deleted=true} gives the 휴지통: only the soft-deleted items of the type. */
    @GetMapping("/api/projects/{p}/items")
    ResponseEntity<?> list(@PathVariable long p, @RequestParam ItemType type, @RequestParam(required = false) Long parent,
            @RequestParam(defaultValue = "false") boolean deleted, @RequestHeader(value = HttpHeaders.ACCEPT_ENCODING, required = false) String encodings) {
        if (deleted) {
            return ResponseEntity.ok(new ListPayload(templates.resolve(p, type, null).version(), items.listDeleted(p, type, parent), List.of(),
                    Map.of(), Map.of()));
        }
        ListBody body = loads.get(new ListKey(p, type, parent), () -> ListBody.of(json, new ListPayload(templates.resolve(p, type, null).version(),
                items.list(p, type, parent), links.forList(p, type), comments.openCounts(p, type, parent), attachments.counts(p, type, parent))));
        var ok = ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).header(HttpHeaders.VARY, HttpHeaders.ACCEPT_ENCODING);
        return takesGzip(encodings) ? ok.header(HttpHeaders.CONTENT_ENCODING, "gzip").body(body.gzip()) : ok.body(body.plain());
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

    /** {@code ids=1,2,3}: code and name of those live items of the project, for ITEM_REF cells and link targets. */
    @GetMapping("/api/projects/{p}/items/refs")
    List<ItemLabel> refs(@PathVariable long p, @RequestParam(defaultValue = "") List<Long> ids) {
        return items.labels(p, ids);
    }

    @GetMapping("/api/items/{id}")
    ItemDto get(@PathVariable long id) {
        return items.get(id);
    }

    @GetMapping("/api/items/{id}/history")
    List<HistoryEntry> history(@PathVariable long id) {
        return history.list(id);
    }

    /** {@code at} is an ISO-8601 instant, e.g. 2026-11-24T01:00:00Z. */
    @GetMapping("/api/items/{id}/as-of")
    ItemDto asOf(@PathVariable long id, @RequestParam Instant at) {
        return history.asOf(id, at);
    }

    @PostMapping("/api/history/{hid}/restore")
    BatchResult restore(UserPrincipal u, @PathVariable long hid) {
        return history.restoreField(u, hid);
    }

    @PostMapping("/api/projects/{p}/batch")
    BatchResult batch(UserPrincipal u, @PathVariable long p, @RequestBody Batch b) {
        return items.apply(u, p, b);
    }
}
