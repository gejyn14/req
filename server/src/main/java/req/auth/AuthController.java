package req.auth;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import java.util.List;
import java.util.Map;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    public record LoginRequest(@NotBlank(message = "아이디를 입력하세요.") String login,
            @NotBlank(message = "비밀번호를 입력하세요.") String password) {}

    public record PasswordRequest(@NotBlank(message = "현재 비밀번호를 입력하세요.") String current,
            @NotBlank(message = "새 비밀번호를 입력하세요.") String next) {}

    private final AuthService auth;
    private final UserDirectory directory;
    private final AuditLog audit;
    private final SecurityContextRepository contextRepository;

    public AuthController(AuthService auth, UserDirectory directory, AuditLog audit,
            SecurityContextRepository contextRepository) {
        this.auth = auth;
        this.directory = directory;
        this.audit = audit;
        this.contextRepository = contextRepository;
    }

    static Map<String, Object> userJson(UserPrincipal p) {
        var m = new java.util.LinkedHashMap<String, Object>();
        m.put("id", p.id());
        m.put("login", p.login());
        m.put("displayName", p.displayName());
        m.put("role", p.role().name());
        m.put("roleLabel", p.role().label());
        m.put("capabilities", p.role().capabilities().stream().map(Enum::name).toList());
        m.put("bizIds", p.bizIds());
        m.put("mustChangePassword", p.mustChangePassword());
        return m;
    }

    @PostMapping("/login")
    Map<String, Object> login(@Valid @RequestBody LoginRequest body, HttpServletRequest req, HttpServletResponse res) {
        UserRepository.Row u = auth.authenticate(body.login(), body.password(), req.getRemoteAddr());
        if (req.getSession(false) != null) req.changeSessionId(); // new session id after login
        SecurityContext ctx = SecurityContextHolder.createEmptyContext();
        ctx.setAuthentication(UsernamePasswordAuthenticationToken.authenticated(String.valueOf(u.id()), null,
                List.of(new SimpleGrantedAuthority("ROLE_" + u.role().name()))));
        SecurityContextHolder.setContext(ctx);
        contextRepository.saveContext(ctx, req, res);
        return Map.of("user", userJson(directory.principal(u.id())));
    }

    @PostMapping("/logout")
    Map<String, Object> logout(UserPrincipal me, HttpServletRequest req) {
        audit.record(me.id(), me.login(), "LOGOUT", Map.of(), req.getRemoteAddr());
        HttpSession session = req.getSession(false);
        if (session != null) session.invalidate();
        SecurityContextHolder.clearContext();
        return Map.of();
    }

    @GetMapping("/me")
    Map<String, Object> me(UserPrincipal me) {
        return userJson(me);
    }

    @PostMapping("/password")
    Map<String, Object> password(UserPrincipal me, @Valid @RequestBody PasswordRequest body, HttpServletRequest req) {
        auth.changePassword(me, body.current(), body.next(), req.getRemoteAddr());
        return Map.of();
    }
}
