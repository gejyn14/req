package req.deck;

import java.util.List;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import req.attachment.ContentDisposition;
import req.attachment.ContentTypes;
import req.auth.UserPrincipal;

@RestController
class DeckController {

    private final DeckService decks;

    DeckController(DeckService decks) {
        this.decks = decks;
    }

    @GetMapping("/api/projects/{projectId}/decks")
    List<DeckService.DeckSummary> list(@PathVariable long projectId, @RequestParam(required = false) Long goalId) {
        return decks.list(projectId, goalId);
    }

    @PostMapping(value = "/api/projects/{projectId}/decks", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    DeckService.DeckView create(UserPrincipal u, @PathVariable long projectId, @RequestParam long bizId,
            @RequestParam(required = false) Long goalId, @RequestParam MultipartFile file) {
        return decks.create(u, projectId, bizId, goalId, file);
    }

    record GoalBody(Long goalId) {}

    /** Puts the deck under an RFP 요구사항; {@code goalId} null takes it out. */
    @PutMapping("/api/decks/{id}/goal")
    DeckService.DeckView setGoal(UserPrincipal u, @PathVariable long id, @RequestBody GoalBody body) {
        return decks.setGoal(u, id, body == null ? null : body.goalId());
    }

    /** The deck with one version's slides (default: the newest). */
    @GetMapping("/api/decks/{id}")
    DeckService.DeckView view(UserPrincipal u, @PathVariable long id, @RequestParam(required = false) Integer version) {
        return decks.view(u, id, version);
    }

    @PostMapping(value = "/api/decks/{id}/versions", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    DeckService.DeckView addVersion(UserPrincipal u, @PathVariable long id, @RequestParam MultipartFile file) {
        return decks.addVersion(u, id, file);
    }

    @DeleteMapping("/api/decks/{id}")
    ResponseEntity<Void> delete(UserPrincipal u, @PathVariable long id) {
        decks.delete(u, id);
        return ResponseEntity.noContent().build();
    }

    /** The file as it was uploaded. */
    @GetMapping("/api/decks/{id}/versions/{version}/file")
    ResponseEntity<Resource> file(@PathVariable long id, @PathVariable int version) {
        DeckService.Served s = decks.file(id, version);
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(ContentTypes.DOWNLOAD))
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.header(s.fileName(), false))
                .header("X-Content-Type-Options", "nosniff")
                .body(new FileSystemResource(s.path()));
    }

    /** One sheet of an Excel 기획서, as {@link DeckService#grid} keeps it. A version's sheets never change. */
    @GetMapping("/api/decks/{id}/versions/{version}/sheets/{no}")
    ResponseEntity<String> sheet(@PathVariable long id, @PathVariable int version, @PathVariable int no) {
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON)
                .header(HttpHeaders.CACHE_CONTROL, "private, max-age=31536000, immutable")
                .body(decks.grid(id, version, no));
    }

    /** A slide drawn as PNG ({@code kind}: image or thumb); 404 until it is drawn. Once drawn it never changes. */
    @GetMapping("/api/decks/{id}/versions/{version}/slides/{no}/{kind:image|thumb}")
    ResponseEntity<Resource> image(@PathVariable long id, @PathVariable int version, @PathVariable int no, @PathVariable String kind) {
        return decks.image(id, version, no, kind.equals("thumb"))
                .<ResponseEntity<Resource>>map(p -> ResponseEntity.ok().contentType(MediaType.IMAGE_PNG)
                        .header("X-Content-Type-Options", "nosniff")
                        .header(HttpHeaders.CACHE_CONTROL, "private, max-age=31536000, immutable")
                        .body(new FileSystemResource(p)))
                .orElseGet(() -> ResponseEntity.notFound().build());
    }
}
