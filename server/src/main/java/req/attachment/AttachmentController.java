package req.attachment;

import java.util.List;
import java.util.Map;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import req.auth.UserPrincipal;

/**
 * Attachments over REST, for every signed-in role; the rules are in {@link AttachmentService}. Uploads are multipart
 * with one part {@code file} (the CSRF header as on every write).
 */
@RestController
public class AttachmentController {

    private final AttachmentService attachments;

    public AttachmentController(AttachmentService attachments) {
        this.attachments = attachments;
    }

    @PostMapping(value = "/api/items/{id}/attachments", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    AttachmentView addToItem(UserPrincipal u, @PathVariable long id, @RequestParam("file") MultipartFile file) {
        return attachments.addToItem(u, id, file);
    }

    @PostMapping(value = "/api/comments/{id}/attachments", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    AttachmentView addToComment(UserPrincipal u, @PathVariable long id, @RequestParam("file") MultipartFile file) {
        return attachments.addToComment(u, id, file);
    }

    /** Newest first; {@code removed=true}: the removed ones (삭제된 파일). */
    @GetMapping("/api/items/{id}/attachments")
    List<AttachmentView> forItem(@PathVariable long id, @RequestParam(defaultValue = "false") boolean removed) {
        return attachments.list(id, removed);
    }

    /** One item's count, for a store of that item alone. */
    @GetMapping("/api/items/{id}/attachment-count")
    Map<String, Integer> count(@PathVariable long id) {
        return Map.of("count", attachments.countFor(id));
    }

    /**
     * The file: images and PDFs inline with their stored type, everything else as an octet-stream download; always
     * {@code nosniff}. Its bytes never change (they are its hash), so the browser may keep it a day and revalidate by ETag.
     */
    @GetMapping("/api/attachments/{id}")
    ResponseEntity<Resource> open(@PathVariable long id) {
        AttachmentService.Served s = attachments.open(id);
        AttachmentView v = s.view();
        boolean inline = ContentTypes.inline(v.contentType());
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(inline ? v.contentType() : ContentTypes.DOWNLOAD))
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.header(v.fileName(), inline))
                .header("X-Content-Type-Options", "nosniff")
                .header(HttpHeaders.CACHE_CONTROL, "private, max-age=86400")
                .eTag('"' + s.sha256() + '"')
                .body(new FileSystemResource(s.path()));
    }

    @DeleteMapping("/api/attachments/{id}")
    AttachmentView remove(UserPrincipal u, @PathVariable long id) {
        return attachments.remove(u, id);
    }

    @PostMapping("/api/attachments/{id}/restore")
    AttachmentView restore(UserPrincipal u, @PathVariable long id) {
        return attachments.restore(u, id);
    }
}
