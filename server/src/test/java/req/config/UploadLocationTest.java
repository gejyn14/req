package req.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;

/**
 * The bundle's config sets {@code spring.servlet.multipart.location: ./data/tmp}: a relative upload folder means the
 * working directory (as {@code req.storage.dir} does), not Tomcat's own temp folder, and it is made at startup.
 */
@TestPropertySource(properties = "spring.servlet.multipart.location=build/upload-location-test/tmp")
class UploadLocationTest extends IntegrationTest {

    private static final Path DIR = Path.of("build/upload-location-test/tmp").toAbsolutePath();

    /** Runs before the context starts (that starts with the first test instance). */
    @BeforeAll
    static void removeEarlierRun() throws IOException {
        Path root = DIR.getParent();
        if (!Files.exists(root)) return;
        try (Stream<Path> all = Files.walk(root)) {
            for (Path p : all.sorted(Comparator.reverseOrder()).toList()) Files.delete(p);
        }
    }

    @Test
    void relativeLocationIsMadeUnderTheWorkingDirectoryAndTakesUploads() {
        assertThat(DIR).isDirectory();

        TestSession admin = admin();
        long project = jdbc.sql("select min(id) from project").query(Long.class).single();
        TestResponse created = admin.post("/api/projects/" + project + "/batch",
                Map.of("creates", List.of(Map.of("type", "SCREEN", "values", Map.of("name", "업로드 폴더")))));
        assertThat(created.status()).isEqualTo(200);
        long item = created.json().path("createdIds").get(0).asLong();

        TestResponse up = admin.upload("/api/items/" + item + "/attachments", "file", "temp.txt",
                "업로드 임시 폴더".getBytes(StandardCharsets.UTF_8));
        assertThat(up.status()).as("%s", up.json()).isEqualTo(200);
    }
}
