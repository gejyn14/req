package req.item;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpHeaders;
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
import req.common.GzipJson;
import req.common.SharedReads;
import req.impact.ImpactService;
import req.link.ItemRef;
import req.link.LinkService;
import req.link.LinkSet;
import req.meta.ItemType;
import req.analysis.AnalysisService;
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
    private final ImpactService impact;
    private final AnalysisService analysis;
    private final JsonMapper json;
    private final SharedReads<ListKey, GzipJson> loads = new SharedReads<>();

    private record ListKey(long project, ItemType type, Long parent) {}

    public ItemController(ItemService items, HistoryService history, TemplateService templates, LinkService links, CommentService comments,
            AttachmentService attachments, ImpactService impact, AnalysisService analysis, JsonMapper json) {
        this.items = items;
        this.history = history;
        this.templates = templates;
        this.links = links;
        this.comments = comments;
        this.attachments = attachments;
        this.impact = impact;
        this.analysis = analysis;
        this.json = json;
    }

    /** {@code deleted=true} gives the 휴지통: only the soft-deleted items of the type. */
    @GetMapping("/api/projects/{p}/items")
    ResponseEntity<?> list(@PathVariable long p, @RequestParam ItemType type, @RequestParam(required = false) Long parent,
            @RequestParam(defaultValue = "false") boolean deleted, @RequestHeader(value = HttpHeaders.ACCEPT_ENCODING, required = false) String encodings) {
        if (deleted) {
            return ResponseEntity.ok(new ListPayload(templates.resolve(p, type, null).version(), items.listDeleted(p, type, parent), List.of(),
                    List.of(), Map.of(), Map.of(), Map.of(), AnalysisService.ListMarks.NONE));
        }
        return loads.get(new ListKey(p, type, parent), () -> {
            int version = templates.resolve(p, type, null).version();
            List<ItemDto> rows = items.list(p, type, parent);
            LinkSet linked = links.forList(p, type);
            return GzipJson.of(json, new ListPayload(version, rows, linked.links(), linked.ends(), comments.openCounts(p, type, parent),
                    attachments.counts(p, type, parent), impact.counts(p, type, parent), analysis.marks(p, type, parent)));
        }).response(encodings);
    }

    /**
     * {@code ids=1,2,3}: code, name and status of those live items of the project, for ITEM_REF cells, link targets and a
     * body's chips (one call for every chip of a page). With {@code at} (an ISO-8601 instant), as they stood then: the
     * chips of an old version of a document.
     */
    @GetMapping("/api/projects/{p}/items/refs")
    List<ItemRef> refs(@PathVariable long p, @RequestParam(defaultValue = "") List<Long> ids, @RequestParam(required = false) Instant at) {
        return items.labels(p, ids, at);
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
