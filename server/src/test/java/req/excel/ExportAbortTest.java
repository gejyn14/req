package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.io.InputStream;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

/**
 * A download cancelled halfway (the user closes the tab or presses 취소): the client went away, nothing failed. It
 * leaves at most one INFO or DEBUG line, and no WARN or ERROR, from anywhere in the server.
 */
class ExportAbortTest extends ExportFixture {

    private final ListAppender<ILoggingEvent> all = new ListAppender<>();

    @AfterEach
    void detach() {
        ((Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME)).detachAppender(all);
    }

    @Test
    void aDownloadTheClientWalksAwayFromLeavesOneQuietLine() throws Exception {
        setUpProject();
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, fields, created_by, updated_by)
                select ?, 'SCREEN', 'S' || g, repeat('이름', 40) || g, lpad(g::text, 8, '0'),
                  jsonb_build_object('content', repeat('내용 ' || g, 60)), ?, ? from generate_series(1, 20000) g""")
                .param(project).param(admin.id()).param(admin.id()).update();
        List<Long> ids = jdbc.sql("select id from item where project_id = ? order by sort_key").param(project).query(Long.class).list();
        var session = admin(); // its login is a request: the servlet's first-request lines are out of the way
        all.start();
        ((Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME)).addAppender(all);

        HttpResponse<InputStream> r = session.postForStream("/api/projects/" + project + "/export",
                Map.of("type", "SCREEN", "itemIds", ids, "columns", List.of("code", "name", "fields.content")));
        assertThat(r.statusCode()).isEqualTo(200);
        try (InputStream in = r.body()) {
            assertThat(in.readNBytes(64 * 1024)).hasSize(64 * 1024); // the first part of the file, then the user walks away
        }
        // The export notices on its next writes; give it time to stop and log.
        long until = System.nanoTime() + 15_000_000_000L;
        while (System.nanoTime() < until && List.copyOf(all.list).stream().noneMatch(e -> e.getFormattedMessage().contains("export"))) {
            Thread.sleep(50);
        }
        Thread.sleep(1_000);
        List<ILoggingEvent> lines = List.copyOf(all.list).stream().filter(e -> e.getLevel().isGreaterOrEqual(Level.DEBUG)).toList();
        lines.forEach(e -> System.out.println("EXPORT-ABORT-LOG " + e.getLevel() + " " + e.getLoggerName() + ": " + e.getFormattedMessage()
                + (e.getThrowableProxy() == null ? "" : " [" + e.getThrowableProxy().getClassName() + "]")));
        assertThat(lines).noneMatch(e -> e.getLevel().isGreaterOrEqual(Level.WARN));
        assertThat(lines).hasSizeLessThanOrEqualTo(1);
        assertThat(lines).allSatisfy(e -> {
            assertThat(e.getThrowableProxy()).as("no stack trace").isNull();
            assertThat(e.getFormattedMessage()).contains("export").contains("project=" + project);
        });
    }
}
