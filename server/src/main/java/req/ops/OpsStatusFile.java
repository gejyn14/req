package req.ops;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The file the VM's watcher (container/req/watch.sh, every 5 minutes) writes into the data volume: the problems it has
 * alerted on and when it last ran. {@code req.ops.status-file} names it (the container sets /var/lib/req/ops-status.json);
 * unset, as in the bundle install, dev and tests, there is no watcher and nothing to show.
 */
@Component
public class OpsStatusFile {

    private static final Logger log = LoggerFactory.getLogger(OpsStatusFile.class);

    /** The watcher runs every 5 minutes: a file older than this means it stopped. */
    static final Duration STALE = Duration.ofMinutes(20);
    static final int MAX_BYTES = 64 * 1024;
    static final int MAX_PROBLEMS = 20;
    static final int MAX_MESSAGE = 500;

    public record Problem(String check, String level, String message, Long since) {}

    /** {@code watched}: a watcher writes the file. {@code checkedAt}: its last run, epoch seconds. */
    public record Status(boolean watched, Long checkedAt, boolean stale, List<Problem> problems) {
        static final Status NONE = new Status(false, null, false, List.of());
    }

    private final Path path;
    private final Clock clock;
    private final JsonMapper json;

    OpsStatusFile(@Value("${req.ops.status-file:}") String file, Clock clock, JsonMapper json) {
        this.path = file.isBlank() ? null : Path.of(file);
        this.clock = clock;
        this.json = json;
    }

    public Status read() {
        if (path == null || !Files.isRegularFile(path)) return Status.NONE;
        JsonNode n;
        try (InputStream in = Files.newInputStream(path)) {
            byte[] bytes = in.readNBytes(MAX_BYTES + 1);
            if (bytes.length > MAX_BYTES) throw new IOException("larger than " + MAX_BYTES + " bytes");
            n = json.readTree(bytes);
        } catch (IOException | JacksonException e) {
            log.warn("cannot read the watcher's status file {}: {}", path, e.getMessage());
            return new Status(true, null, true, List.of(new Problem("watch", "warn",
                    "서버 감시 결과(" + path + ")를 읽지 못했습니다. VM 에서 req-status 로 보세요.", null)));
        }
        long checkedAt = n.path("checkedAt").asLong(0);
        String name = n.path("name").asString("req");
        if (!name.matches("[a-z][a-z0-9-]{0,30}")) name = "req";
        List<Problem> problems = new ArrayList<>();
        boolean stale = checkedAt <= 0 || clock.instant().getEpochSecond() - checkedAt > STALE.toSeconds();
        if (stale) {
            problems.add(new Problem("watch", "warn", "서버 감시가 " + STALE.toMinutes() + "분 넘게 돌지 않았습니다. VM 에서 "
                    + "systemctl status " + name + "-watch.timer 를 보세요.", checkedAt > 0 ? checkedAt : null));
        }
        for (JsonNode p : n.path("problems")) {
            if (problems.size() >= MAX_PROBLEMS) break;
            String level = p.path("level").asString("");
            String check = p.path("check").asString("");
            String message = p.path("message").asString("").strip();
            if (!(level.equals("warn") || level.equals("crit")) || !check.matches("[a-z_]{1,32}") || message.isEmpty()) continue;
            if (message.length() > MAX_MESSAGE) message = message.substring(0, MAX_MESSAGE) + "…";
            long since = p.path("since").asLong(0);
            problems.add(new Problem(check, level, message, since > 0 ? since : null));
        }
        return new Status(true, checkedAt > 0 ? checkedAt : null, stale, List.copyOf(problems));
    }
}
