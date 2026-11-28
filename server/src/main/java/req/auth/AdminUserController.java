package req.auth;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import req.common.ApiException;

@RestController
@RequestMapping("/api/admin/users")
public class AdminUserController {

    /** {@code bizIds}: the 업무 the account starts with, given in the same step. */
    public record CreateRequest(@NotBlank(message = "아이디를 입력하세요.") String login, String displayName,
            String department, @NotBlank(message = "역할을 고르세요.") String role, Set<Long> bizIds) {}

    private final UserService service;
    private final UserImportService importer;

    public AdminUserController(UserService service, UserImportService importer) {
        this.service = service;
        this.importer = importer;
    }

    @GetMapping
    List<Map<String, Object>> list(UserPrincipal me) {
        return service.list(me);
    }

    @PostMapping
    Map<String, Object> create(UserPrincipal me, @Valid @RequestBody CreateRequest body, HttpServletRequest req) {
        Role role = Role.parse(body.role());
        if (role == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ROLE", "알 수 없는 역할입니다.");
        return service.create(me, body.login(), body.displayName(), body.department(), role,
                body.bizIds() == null ? Set.of() : body.bizIds(), req.getRemoteAddr());
    }

    @PatchMapping("/{id}")
    Map<String, Object> update(UserPrincipal me, @PathVariable long id, @RequestBody UserService.Patch body,
            HttpServletRequest req) {
        return service.update(me, id, body, req.getRemoteAddr());
    }

    @PostMapping("/{id}/reset-password")
    Map<String, Object> resetPassword(UserPrincipal me, @PathVariable long id, HttpServletRequest req) {
        return Map.of("tempPassword", service.resetPassword(me, id, req.getRemoteAddr()));
    }

    @PostMapping(value = "/import", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    ResponseEntity<byte[]> importUsers(UserPrincipal me, @RequestParam("file") @NotNull MultipartFile file,
            HttpServletRequest req) throws IOException {
        byte[] result = importer.importUsers(me, file.getInputStream(), req.getRemoteAddr());
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"user-import-result.xlsx\"")
                .body(result);
    }
}
