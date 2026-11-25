package req.config;

import java.time.Duration;
import java.util.Arrays;
import org.springframework.boot.autoconfigure.web.WebProperties;
import org.springframework.boot.info.BuildProperties;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.CacheControl;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.ViewControllerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration(proxyBeanMethods = false)
public class WebConfig implements WebMvcConfigurer {

    /** Deepest client-side route that the SPA fallback covers. */
    private static final int MAX_SPA_DEPTH = 8;

    /** The assets folder of every static location (the jar's classpath:/static/, the e2e profile's web/dist). */
    private final String[] assetLocations;

    public WebConfig(WebProperties web) {
        this.assetLocations = Arrays.stream(web.getResources().getStaticLocations()).map(l -> l + "assets/").toArray(String[]::new);
    }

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
     * The web build names every file under /assets by its content hash: a changed file gets a new name, so a browser
     * keeps each one a year without asking again. Everything else, index.html (which names them) first, keeps Spring
     * Security's no-cache, no-store: an open tab sees a new version at once. A missing file is a 404 with no caching.
     */
    @Override
    public void addResourceHandlers(ResourceHandlerRegistry registry) {
        registry.addResourceHandler("/assets/**")
                .addResourceLocations(assetLocations)
                .setCacheControl(CacheControl.maxAge(Duration.ofDays(365)).cachePublic().immutable());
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
