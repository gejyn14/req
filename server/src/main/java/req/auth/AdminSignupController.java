package req.auth;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 사용자 관리 → 가입 신청: the 회원 가입 requests waiting, to approve or refuse (SignupService). */
@RestController
@RequestMapping("/api/admin/signups")
public class AdminSignupController {

    /** {@code bizIds}: the 업무 the account starts with. */
    public record ApproveRequest(@NotBlank(message = "역할을 고르세요.") String role, Set<Long> bizIds) {}

    private final SignupService service;

    public AdminSignupController(SignupService service) {
        this.service = service;
    }

    @GetMapping
    List<Map<String, Object>> list(UserPrincipal me) {
        return service.list(me);
    }

    @PostMapping("/{id}/approve")
    Map<String, Object> approve(UserPrincipal me, @PathVariable long id, @Valid @RequestBody ApproveRequest body,
            HttpServletRequest req) {
        return service.approve(me, id, body.role(), body.bizIds() == null ? Set.of() : body.bizIds(), req.getRemoteAddr());
    }

    @PostMapping("/{id}/reject")
    Map<String, Object> reject(UserPrincipal me, @PathVariable long id, HttpServletRequest req) {
        service.reject(me, id, req.getRemoteAddr());
        return Map.of();
    }
}
