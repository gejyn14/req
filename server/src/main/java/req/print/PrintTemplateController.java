package req.print;

import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import req.auth.Capability;
import req.auth.UserPrincipal;

/** The print template of 문서로 보기: every signed-in user reads it; {@link Capability#PROJECT_SETTINGS} changes it. */
@RestController
public class PrintTemplateController {

    /** {@code logoId}: the logo as the template has it (the upload sets it), or null for none. */
    public record Body(String titleFormat, String company, String header, String footer, Long logoId) {}

    private final PrintTemplateService service;

    PrintTemplateController(PrintTemplateService service) {
        this.service = service;
    }

    @GetMapping("/api/projects/{p}/print-template")
    PrintTemplate get(@PathVariable long p) {
        return service.get(p);
    }

    @PutMapping("/api/admin/projects/{p}/print-template")
    PrintTemplate save(UserPrincipal me, @PathVariable long p, @RequestBody Body body) {
        me.require(Capability.PROJECT_SETTINGS);
        return service.save(me, p, body.titleFormat(), body.company(), body.header(), body.footer(), body.logoId());
    }

    /** Multipart with one part {@code file}: a picture, which becomes the logo at once. */
    @PostMapping(value = "/api/admin/projects/{p}/print-template/logo", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    PrintTemplate logo(UserPrincipal me, @PathVariable long p, @RequestParam("file") MultipartFile file) {
        me.require(Capability.PROJECT_SETTINGS);
        return service.uploadLogo(me, p, file);
    }
}
