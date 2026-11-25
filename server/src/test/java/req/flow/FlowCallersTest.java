package req.flow;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/**
 * P1: {@code ItemService.applyFlow} is public so req.flow can call it, and nothing else may: it writes the status of
 * 현업 and BA 요구사항 with no permission check. A source scan stands in for a package boundary.
 */
class FlowCallersTest {

    private static final Path MAIN = Path.of("src/main/java");

    @Test
    void onlyReqFlowCallsApplyFlow() throws IOException {
        assertThat(MAIN.resolve("req/item/ItemService.java")).as("run from the server project").exists();
        List<String> callers;
        try (Stream<Path> files = Files.walk(MAIN)) {
            callers = files.filter(f -> f.toString().endsWith(".java"))
                    .filter(f -> !f.startsWith(MAIN.resolve("req/flow")))
                    .filter(f -> read(f).contains(".applyFlow("))
                    .map(f -> MAIN.relativize(f).toString())
                    .toList();
        }
        assertThat(callers).isEmpty();
    }

    @Test
    void reqFlowDoesCallIt() throws IOException {
        try (Stream<Path> files = Files.walk(MAIN.resolve("req/flow"))) {
            assertThat(files.filter(f -> read(f).contains(".applyFlow("))).isNotEmpty();
        }
    }

    private static String read(Path f) {
        try {
            return Files.isRegularFile(f) ? Files.readString(f) : "";
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }
}
