package req.doc;

import java.time.Clock;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import req.attachment.ContentDisposition;
import req.auth.UserPrincipal;
import req.meta.ItemType;

/** A document's 버전 기록, the search over documents and a list's documents as a zip, for every signed-in role. */
@RestController
public class DocController {

    private static final MediaType ZIP = MediaType.parseMediaType("application/zip");

    /** The documents' export: the list's type and its rows in the order shown. */
    record ExportBody(ItemType type, List<Long> itemIds) {}

    private final DocService docs;
    private final DocExport export;
    private final Clock clock;

    public DocController(DocService docs, DocExport export, Clock clock) {
        this.docs = docs;
        this.export = export;
        this.clock = clock;
    }

    /** GET /api/items/{id}/document/versions: every kept snapshot, newest first. 404 when the item has no document. */
    @GetMapping("/api/items/{id}/document/versions")
    List<DocService.Version> versions(@PathVariable long id) {
        return docs.versions(id);
    }

    /** GET /api/items/{id}/document/versions/{versionId}: the snapshot's Yjs state, as the client uploaded it. */
    @GetMapping("/api/items/{id}/document/versions/{versionId}")
    ResponseEntity<byte[]> version(@PathVariable long id, @PathVariable long versionId) {
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_OCTET_STREAM).cacheControl(CacheControl.noStore())
                .body(docs.version(id, versionId));
    }

    /** POST /api/items/{id}/document/versions/{versionId}/restored: 이 버전으로 되돌리기 took this version's content. Writers only. */
    @PostMapping("/api/items/{id}/document/versions/{versionId}/restored")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void restored(UserPrincipal u, @PathVariable long id, @PathVariable long versionId) {
        docs.restored(u, id, versionId, clock.instant());
    }

    /** POST /api/projects/{p}/documents/export: the listed items' documents as one zip, written as it is read. */
    @PostMapping("/api/projects/{p}/documents/export")
    ResponseEntity<StreamingResponseBody> export(@PathVariable long p, @RequestBody ExportBody body) {
        DocExport.Plan plan = export.plan(p, body.type(), body.itemIds()); // every 4xx is decided here, before the stream starts
        return ResponseEntity.ok()
                .header("Content-Disposition", ContentDisposition.header(plan.fileName(), false))
                .header("Cache-Control", "no-store")
                .contentType(ZIP)
                .body(out -> export.write(out, plan));
    }

    /** GET /api/projects/{p}/documents/search?q=: live items whose document's readable copy holds the text, latest first. */
    @GetMapping("/api/projects/{p}/documents/search")
    List<DocService.Hit> search(@PathVariable long p, @RequestParam(defaultValue = "") String q) {
        return docs.search(p, q);
    }
}
