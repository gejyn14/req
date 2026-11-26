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
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;

/** A document's 버전 기록 and the search over documents, for every signed-in role. */
@RestController
public class DocController {

    private final DocService docs;
    private final Clock clock;

    public DocController(DocService docs, Clock clock) {
        this.docs = docs;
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

    /** GET /api/projects/{p}/documents/search?q=: live items whose document's readable copy holds the text, latest first. */
    @GetMapping("/api/projects/{p}/documents/search")
    List<DocService.Hit> search(@PathVariable long p, @RequestParam(defaultValue = "") String q) {
        return docs.search(p, q);
    }
}
