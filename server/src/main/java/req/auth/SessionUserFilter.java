package req.auth;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;
import req.common.ApiErrorHandler;
import tools.jackson.databind.json.JsonMapper;

/**
 * Re-reads the signed-in user on every request, so role changes and deactivation apply at once, and blocks everything
 * except me/password/logout while the password must be changed.
 */
public class SessionUserFilter extends OncePerRequestFilter {

    public static final String PRINCIPAL_ATTRIBUTE = SessionUserFilter.class.getName() + ".PRINCIPAL";
    private static final Set<String> ALLOWED_WHEN_MUST_CHANGE =
            Set.of("/api/auth/me", "/api/auth/password", "/api/auth/logout");

    private final UserDirectory directory;
    private final JsonMapper json;

    public SessionUserFilter(UserDirectory directory, JsonMapper json) {
        this.directory = directory;
        this.json = json;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth instanceof UsernamePasswordAuthenticationToken && auth.isAuthenticated()) {
            Optional<UserPrincipal> found = parseId(auth.getName()).flatMap(directory::find);
            if (found.isEmpty()) {
                SecurityContextHolder.clearContext();
                HttpSession session = request.getSession(false);
                if (session != null) session.invalidate();
            } else {
                UserPrincipal p = found.get();
                request.setAttribute(PRINCIPAL_ATTRIBUTE, p);
                SecurityContextHolder.getContext().setAuthentication(UsernamePasswordAuthenticationToken.authenticated(
                        auth.getName(), null, java.util.List.of(new SimpleGrantedAuthority("ROLE_" + p.role().name()))));
                String path = request.getRequestURI();
                if (p.mustChangePassword() && path.startsWith("/api/") && !ALLOWED_WHEN_MUST_CHANGE.contains(path)) {
                    response.setStatus(HttpStatus.FORBIDDEN.value());
                    response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                    response.setCharacterEncoding("UTF-8");
                    response.getWriter().write(json.writeValueAsString(ApiErrorHandler.body("PASSWORD_CHANGE_REQUIRED",
                            "비밀번호를 변경해야 합니다.", Map.of())));
                    return;
                }
            }
        }
        chain.doFilter(request, response);
    }

    private static Optional<Long> parseId(String name) {
        try {
            return Optional.of(Long.parseLong(name));
        } catch (NumberFormatException e) {
            return Optional.empty();
        }
    }
}
