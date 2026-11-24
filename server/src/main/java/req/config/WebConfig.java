package req.config;

import org.springframework.boot.info.BuildProperties;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.ViewControllerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration(proxyBeanMethods = false)
public class WebConfig implements WebMvcConfigurer {

    /** Deepest client-side route that the SPA fallback covers. */
    private static final int MAX_SPA_DEPTH = 8;

    /** Identifies the running build to clients (WebSocket hello); "dev" when not built by Gradle. */
    public record BuildId(String value) {}

    /** {@code req.build.id}, when set, replaces the Gradle build id (tests pin it). */
    @Bean
    BuildId buildId(ObjectProvider<BuildProperties> build, @Value("${req.build.id:}") String override) {
        if (!override.isBlank()) return new BuildId(override);
        BuildProperties props = build.getIfAvailable();
        String id = props == null ? null : props.get("id");
        return new BuildId(id == null ? "dev" : id);
    }

    /**
     * Client-side routes forward to /index.html. Excluded: /api, /ws, /actuator, and any path whose last segment
     * contains a dot (those are real files and fall through to the static resource handler).
     */
    @Override
    public void addViewControllers(ViewControllerRegistry registry) {
        String first = "{first:(?!api$|ws$|actuator$)[^.]*}";
        String last = "{last:[^.]*}";
        registry.addViewController("/" + first).setViewName("forward:/index.html");
        StringBuilder prefix = new StringBuilder("/" + first);
        for (int depth = 2; depth <= MAX_SPA_DEPTH; depth++) {
            registry.addViewController(prefix + "/" + last).setViewName("forward:/index.html");
            prefix.append("/{s").append(depth).append("}");
        }
    }
}
