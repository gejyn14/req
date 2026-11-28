package req.analysis;

import java.util.List;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import req.attachment.ContentDisposition;
import req.auth.UserPrincipal;

/** 현행 분석 가져오기 over REST. The upload's body is the browser-read file as JSON, gzip or not. */
@RestController
public class AnalysisController {

    private final AnalysisService analysis;

    AnalysisController(AnalysisService analysis) {
        this.analysis = analysis;
    }

    @PostMapping(value = "/api/projects/{p}/analysis", consumes = MediaType.ALL_VALUE)
    AnalysisService.RunView upload(UserPrincipal u, @PathVariable long p, @RequestBody byte[] body) {
        return analysis.upload(u, p, body);
    }

    @GetMapping("/api/projects/{p}/analysis")
    List<AnalysisService.RunView> runs(UserPrincipal u, @PathVariable long p) {
        return analysis.runs(u, p);
    }

    @GetMapping("/api/analysis/{id}")
    AnalysisService.RunView run(UserPrincipal u, @PathVariable long id) {
        return analysis.run(u, id);
    }

    @PostMapping("/api/analysis/{id}/resume")
    AnalysisService.RunView resume(UserPrincipal u, @PathVariable long id) {
        return analysis.resume(u, id);
    }

    /** 오류 목록 받기. */
    @GetMapping("/api/analysis/{id}/errors")
    ResponseEntity<byte[]> errors(UserPrincipal u, @PathVariable long id) {
        byte[] body = analysis.errors(u, id);
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.header(analysis.errorsFileName(id), false))
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(body);
    }

    record Review(List<Long> ids) {}

    /** 검토 완료 of the items (and their child rows); {@code {"reviewed": n}}: how many were not reviewed before. */
    @PostMapping("/api/projects/{p}/analysis/review")
    Map<String, Integer> review(UserPrincipal u, @PathVariable long p, @RequestBody Review r) {
        return Map.of("reviewed", analysis.review(u, p, r.ids() == null ? List.of() : r.ids()));
    }

    /** What 삭제 제안 받아들이기 of the rows would take: {@code {"items": n, "links": m}}. */
    @PostMapping("/api/projects/{p}/analysis/deletions/preview")
    AnalysisService.Deletions deletionsPreview(UserPrincipal u, @PathVariable long p, @RequestBody Review r) {
        return analysis.deletionsOf(u, p, r.ids() == null ? List.of() : r.ids());
    }

    /** 삭제 제안 받아들이기: the rows with one go to 휴지통; {@code {"deleted": n, "links": m}}. */
    @PostMapping("/api/projects/{p}/analysis/deletions")
    Map<String, Integer> acceptDeletions(UserPrincipal u, @PathVariable long p, @RequestBody Review r) {
        AnalysisService.Deletions d = analysis.acceptDeletions(u, p, r.ids() == null ? List.of() : r.ids());
        return Map.of("deleted", d.items(), "links", d.links());
    }

    record Proposal(String field) {}

    @PostMapping("/api/items/{id}/analysis/apply")
    void apply(UserPrincipal u, @PathVariable long id, @RequestBody Proposal r) {
        analysis.apply(u, id, r.field());
    }

    @PostMapping("/api/items/{id}/analysis/dismiss")
    void dismiss(UserPrincipal u, @PathVariable long id, @RequestBody Proposal r) {
        analysis.dismiss(u, id, r.field());
    }

    /** The item's mark for 정보 and 문서; 204 when no import wrote or proposed anything of it. */
    @GetMapping("/api/items/{id}/analysis")
    ResponseEntity<AnalysisService.ItemMark> mark(UserPrincipal u, @PathVariable long id) {
        AnalysisService.ItemMark m = analysis.mark(u, id);
        return m == null ? ResponseEntity.noContent().build() : ResponseEntity.ok(m);
    }

    /** The document's named versions (현행 분석 2026-12-01), newest first. */
    @GetMapping("/api/items/{id}/document/named")
    List<AnalysisRepository.Named> named(@PathVariable long id) {
        return analysis.namedVersions(id);
    }

    @GetMapping("/api/items/{id}/document/named/{versionId}")
    ResponseEntity<byte[]> namedVersion(@PathVariable long id, @PathVariable long versionId) {
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_OCTET_STREAM).header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(analysis.namedVersion(id, versionId));
    }
}
