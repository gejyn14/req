package req.excel;

import java.util.List;
import java.util.UUID;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import req.attachment.ContentDisposition;
import req.auth.UserPrincipal;
import req.meta.ItemType;

/**
 * The import wizard's API; the rules are in {@link ImportService}. An upload is multipart with one part {@code file};
 * the rest is JSON on {@code /api/imports/{id}}, which only the uploader may use.
 */
@RestController
public class ImportController {

    /** {@code sheet}: the sheet whose header row the preset reads (0 when left out). */
    record PresetBody(String preset, Integer sheet) {}

    record MappingBody(String name, ImportRequest request) {}

    private final ImportService imports;

    public ImportController(ImportService imports) {
        this.imports = imports;
    }

    /** {@code type}: the list the wizard was opened for, which the suggested mapping is for. */
    @PostMapping(value = "/api/projects/{p}/imports", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    ImportUpload upload(UserPrincipal u, @PathVariable long p, @RequestParam(required = false) ItemType type,
            @RequestParam("file") MultipartFile file) {
        return imports.upload(u, p, type, file);
    }

    @PostMapping("/api/imports/{id}/preset")
    ImportRequest preset(UserPrincipal u, @PathVariable UUID id, @RequestBody PresetBody body) {
        return imports.preset(u, id, body.preset(), body.sheet() == null ? 0 : body.sheet());
    }

    @PostMapping("/api/imports/{id}/preview")
    ImportPreview preview(UserPrincipal u, @PathVariable UUID id, @RequestBody ImportRequest r) {
        return imports.preview(u, id, r);
    }

    @PostMapping("/api/imports/{id}/commit")
    ImportResult commit(UserPrincipal u, @PathVariable UUID id, @RequestBody ImportRequest r) {
        return imports.commit(u, id, r);
    }

    /** The user's own upload back as a download: the rows a commit left out ({@code errorFile}). */
    @GetMapping("/api/imports/{id}/file")
    ResponseEntity<Resource> file(UserPrincipal u, @PathVariable UUID id) {
        ImportSession.Stored s = imports.file(u, id);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.header(s.fileName(), false))
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(new FileSystemResource(s.file()));
    }

    /** 이 매핑 저장: by name, for the request's type, with this upload's header row. */
    @PostMapping("/api/imports/{id}/mappings")
    ImportService.SavedMapping saveMapping(UserPrincipal u, @PathVariable UUID id, @RequestBody MappingBody body) {
        return imports.saveMapping(u, id, body.name(), body.request());
    }

    @GetMapping("/api/projects/{p}/import-mappings")
    List<ImportService.SavedMapping> mappings(@PathVariable long p, @RequestParam ItemType type) {
        return imports.mappings(p, type);
    }
}
