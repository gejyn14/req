package req.item;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import req.attachment.AttachmentService;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.link.LinkService;
import req.meta.ItemType;
import req.template.TemplateService;

/**
 * Items over REST. Lists are written by Jackson straight to the response stream (gzip through server.compression).
 * The grid sends its batches over the WebSocket; the REST batch is for tests and the import.
 */
@RestController
public class ItemController {

    private final ItemService items;
    private final HistoryService history;
    private final TemplateService templates;
    private final LinkService links;
    private final CommentService comments;
    private final AttachmentService attachments;

    public ItemController(ItemService items, HistoryService history, TemplateService templates, LinkService links, CommentService comments,
            AttachmentService attachments) {
        this.items = items;
        this.history = history;
        this.templates = templates;
        this.links = links;
        this.comments = comments;
        this.attachments = attachments;
    }

    /** {@code deleted=true} gives the 휴지통: only the soft-deleted items of the type. */
    @GetMapping("/api/projects/{p}/items")
    ListPayload list(@PathVariable long p, @RequestParam ItemType type, @RequestParam(required = false) Long parent,
            @RequestParam(defaultValue = "false") boolean deleted) {
        int version = templates.resolve(p, type, null).version();
        List<ItemDto> list = deleted ? items.listDeleted(p, type, parent) : items.list(p, type, parent);
        if (deleted) return new ListPayload(version, list, List.of(), Map.of(), Map.of());
        return new ListPayload(version, list, links.forList(p, type), comments.openCounts(p, type), attachments.counts(p, type));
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
