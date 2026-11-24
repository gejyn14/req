package req.config;

import jakarta.servlet.MultipartConfigElement;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.boot.servlet.autoconfigure.MultipartProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Multipart uploads as {@code spring.servlet.multipart.*} says, with one change: a relative {@code location} means the
 * working directory, like {@code req.storage.dir} (Tomcat would put it under its own temp folder, on the system disk),
 * and the folder is made at startup. Without a location Tomcat's temp folder is used, as before.
 */
@Configuration(proxyBeanMethods = false)
public class UploadConfig {

    @Bean
    MultipartConfigElement multipartConfigElement(MultipartProperties multipart) throws IOException {
        return fromWorkingDirectory(multipart.createMultipartConfig());
    }

    static MultipartConfigElement fromWorkingDirectory(MultipartConfigElement config) throws IOException {
        if (config.getLocation().isBlank()) return config;
        Path dir = Files.createDirectories(Path.of(config.getLocation()).toAbsolutePath().normalize());
        return new MultipartConfigElement(dir.toString(), config.getMaxFileSize(), config.getMaxRequestSize(),
                config.getFileSizeThreshold());
    }
}
