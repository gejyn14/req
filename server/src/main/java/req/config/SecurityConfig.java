package req.config;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Arrays;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.access.intercept.AuthorizationFilter;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.security.web.context.RequestAttributeSecurityContextRepository;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.security.web.csrf.CsrfFilter;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.filter.OncePerRequestFilter;
import req.auth.BoundedPasswordEncoder;
import req.auth.Capability;
import req.auth.Role;
import req.auth.SessionUserFilter;
import req.auth.UserDirectory;
import req.common.ApiErrorHandler;
import tools.jackson.databind.json.JsonMapper;

/**
 * Session-cookie security. Open: health, login, 회원 가입, static files and SPA routes. Everything else under /api needs a
 * session; /api/admin needs a staff role ({@link Role#staff()}), its 업무 pages {@link Capability#ADD_BIZ} instead, and each
 * of its handlers the capability it names.
 * Failures are JSON, never redirects.
 */
@Configuration(proxyBeanMethods = false)
@EnableWebSecurity
public class SecurityConfig {

    private static final String[] STAFF = Arrays.stream(Role.values()).filter(Role::staff).map(Enum::name).toArray(String[]::new);
    /** The roles that make 업무 (a BA, who is not staff, among them). */
    private static final String[] ADD_BIZ = Arrays.stream(Role.values()).filter(r -> r.can(Capability.ADD_BIZ)).map(Enum::name)
            .toArray(String[]::new);

    /**
     * bcrypt at strength 12, at most {@code req.security.password.hash-concurrency} hashes at once (0, the default: half
     * the cores), so a crowd of sign-ins cannot take every carrier of the virtual threads ({@link BoundedPasswordEncoder}).
     */
    @Bean
    public static PasswordEncoder passwordEncoder(@Value("${req.security.password.hash-concurrency:0}") int concurrency) {
        int limit = concurrency > 0 ? concurrency : BoundedPasswordEncoder.defaultLimit(Runtime.getRuntime().availableProcessors());
        return new BoundedPasswordEncoder(new BCryptPasswordEncoder(12), limit);
    }

    @Bean
    SecurityContextRepository securityContextRepository() {
        return new HttpSessionSecurityContextRepository();
    }

    /**
     * AI 연결 (req.mcp): /mcp signs each request in by its bearer token alone, in McpController, so this chain never reads or
     * makes a session and has no CSRF (no cookie signs a request in, so another site cannot ride one). It runs before the
     * session chain, which would refuse a POST without the CSRF header.
     */
    @Bean
    @Order(1)
    SecurityFilterChain mcpFilterChain(HttpSecurity http) throws Exception {
        http.securityMatcher("/mcp", "/mcp/**")
                .csrf(csrf -> csrf.disable())
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .securityContext(sc -> sc.securityContextRepository(new RequestAttributeSecurityContextRepository()))
                .formLogin(f -> f.disable())
                .httpBasic(b -> b.disable())
                .logout(l -> l.disable())
                .requestCache(rc -> rc.disable())
                .authorizeHttpRequests(a -> a.anyRequest().permitAll());
        return http.build();
    }

    /**
     * 화면 HTML's files: open to anyone holding a version's path, with no session read or made. They set their own
     * frame-ancestors and caching (ScreenHtmlController), so the screen page may show them in its frame.
     */
    @Bean
    @Order(2)
    SecurityFilterChain screenHtmlFilterChain(HttpSecurity http) throws Exception {
        http.securityMatcher("/screen-html/**")
                .csrf(csrf -> csrf.disable())
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .securityContext(sc -> sc.securityContextRepository(new RequestAttributeSecurityContextRepository()))
                .formLogin(f -> f.disable())
                .httpBasic(b -> b.disable())
                .logout(l -> l.disable())
                .requestCache(rc -> rc.disable())
                .headers(h -> h.frameOptions(f -> f.disable()).cacheControl(c -> c.disable()))
                .authorizeHttpRequests(a -> a.anyRequest().permitAll());
        return http.build();
    }

    @Bean
    SecurityFilterChain securityFilterChain(HttpSecurity http, SecurityContextRepository contextRepository,
            UserDirectory directory, JsonMapper json) throws Exception {
        http.csrf(csrf -> csrf.spa())
                .securityContext(sc -> sc.securityContextRepository(contextRepository))
                .formLogin(f -> f.disable())
                .httpBasic(b -> b.disable())
                .logout(l -> l.disable())
                .requestCache(rc -> rc.disable())
                .authorizeHttpRequests(a -> a
                        .requestMatchers("/actuator/health", "/actuator/health/**", "/api/auth/login", "/api/auth/signup").permitAll()
                        .requestMatchers("/api/admin/projects/*/biz", "/api/admin/projects/*/biz/*", "/api/admin/projects/*/biz/*/move").hasAnyRole(ADD_BIZ)
                        .requestMatchers("/api/admin/**").hasAnyRole(STAFF)
                        .requestMatchers("/api/**").authenticated()
                        .anyRequest().permitAll())
                .exceptionHandling(e -> e
                        .authenticationEntryPoint((req, res, ex) -> write(res, json, HttpStatus.UNAUTHORIZED,
                                "UNAUTHENTICATED", "로그인이 필요합니다."))
                        .accessDeniedHandler((req, res, ex) -> write(res, json, HttpStatus.FORBIDDEN, "FORBIDDEN",
                                "이 일을 할 권한이 없습니다. 새로 고쳐도 같으면 관리자에게 물어보세요.")))
                .addFilterAfter(new CsrfCookieFilter(), CsrfFilter.class)
                .addFilterBefore(new SessionUserFilter(directory, json), AuthorizationFilter.class);
        return http.build();
    }

    private static void write(HttpServletResponse res, JsonMapper json, HttpStatus status, String code, String message)
            throws IOException {
        res.setStatus(status.value());
        res.setContentType(MediaType.APPLICATION_JSON_VALUE);
        res.setCharacterEncoding("UTF-8");
        res.getWriter().write(json.writeValueAsString(ApiErrorHandler.body(code, message, Map.of())));
    }

    /** Spring defers the CSRF token; reading it here makes every response carry the XSRF-TOKEN cookie. */
    static final class CsrfCookieFilter extends OncePerRequestFilter {
        @Override
        protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                throws ServletException, IOException {
            CsrfToken token = (CsrfToken) request.getAttribute(CsrfToken.class.getName());
            if (token != null) token.getToken();
            chain.doFilter(request, response);
        }
    }
}
