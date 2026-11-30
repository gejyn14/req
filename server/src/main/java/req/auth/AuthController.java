package req.auth;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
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

    /** {@code keep}: the desktop app's sign-in, kept across restarts of the app ({@link #KEEP}). */
    public record LoginRequest(@NotBlank(message = "아이디를 입력하세요.") String login,
            @NotBlank(message = "비밀번호를 입력하세요.") String password, Boolean keep) {}

    /** How long the desktop app's session lives idle, and its cookie at all: a month, then the user signs in again. */
    static final Duration KEEP = Duration.ofDays(30);

    /** 회원 가입: {@code role} is the role asked for. */
    public record SignupRequest(@NotBlank(message = "아이디를 입력하세요.") String login,
            @NotBlank(message = "이름을 입력하세요.") String displayName, String department,
            @NotBlank(message = "비밀번호를 입력하세요.") String password, @NotBlank(message = "희망 역할을 고르세요.") String role) {}

    public record PasswordRequest(@NotBlank(message = "현재 비밀번호를 입력하세요.") String current,
            @NotBlank(message = "새 비밀번호를 입력하세요.") String next) {}

    private final AuthService auth;
    private final SignupService signups;
    private final UserRepository users;
    private final UserDirectory directory;
    private final AuditLog audit;
    private final SecurityContextRepository contextRepository;

    public AuthController(AuthService auth, SignupService signups, UserRepository users, UserDirectory directory,
            AuditLog audit, SecurityContextRepository contextRepository) {
        this.auth = auth;
        this.signups = signups;
        this.users = users;
        this.directory = directory;
        this.audit = audit;
        this.contextRepository = contextRepository;
    }

    /** {@code uiVariant}: the screens the user gets, A or B (an A/B test; the data is the same). */
    static Map<String, Object> userJson(UserPrincipal p, String department, String uiVariant) {
        var m = new java.util.LinkedHashMap<String, Object>();
        m.put("id", p.id());
        m.put("login", p.login());
        m.put("displayName", p.displayName());
        m.put("department", department);
        m.put("role", p.role().name());
        m.put("roleLabel", p.role().label());
        m.put("capabilities", p.role().capabilities().stream().map(Enum::name).toList());
        m.put("bizIds", p.bizIds());
        m.put("mustChangePassword", p.mustChangePassword());
        m.put("uiVariant", uiVariant);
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
        if (Boolean.TRUE.equals(body.keep())) keep(req, res);
        return Map.of("user", userJson(directory.principal(u.id()), u.department(), u.uiVariant()));
    }

    /**
     * Tomcat's session cookie dies with the app's webview, and the session after 30 idle minutes. The session store
     * survives server restarts and upgrades (the container's sessions directory), so only a crash ends this one early.
     */
    private static void keep(HttpServletRequest req, HttpServletResponse res) {
        HttpSession session = req.getSession();
        session.setMaxInactiveInterval((int) KEEP.toSeconds());
        var config = req.getServletContext().getSessionCookieConfig();
        String path = config.getPath() != null ? config.getPath() : req.getContextPath().isEmpty() ? "/" : req.getContextPath();
        String name = config.getName() != null ? config.getName() : "JSESSIONID";
        res.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(name, session.getId()).path(path).httpOnly(true)
                .secure(req.isSecure()).sameSite("Lax").maxAge(KEEP).build().toString());
    }

    /** 회원 가입, open like the login: a request for an admin to decide, never an account (SignupService). */
    @PostMapping("/signup")
    Map<String, Object> signup(@Valid @RequestBody SignupRequest body, HttpServletRequest req) {
        signups.submit(body.login(), body.displayName(), body.department(), body.password(), body.role(), req.getRemoteAddr());
        return Map.of();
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
        var row = users.findById(me.id());
        return userJson(me, row.map(UserRepository.Row::department).orElse(""), row.map(UserRepository.Row::uiVariant).orElse("A"));
    }

    @PostMapping("/password")
    Map<String, Object> password(UserPrincipal me, @Valid @RequestBody PasswordRequest body, HttpServletRequest req) {
        auth.changePassword(me, body.current(), body.next(), req.getRemoteAddr());
        return Map.of();
    }
}
