package req.excel;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doCallRealMethod;
import static org.mockito.Mockito.doThrow;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.io.ByteArrayOutputStream;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import req.meta.ItemType;

/** The data source fails after the first chunk went out: logged as an error, and the stream is aborted, never ended. */
class ExportFailureTest extends ExportFixture {

    @MockitoSpyBean ExportRepository repo;

    private final ListAppender<ILoggingEvent> logs = new ListAppender<>();
    /** Every ERROR during the test (the root logger); the application's own are the ones from req.* loggers. */
    private final ListAppender<ILoggingEvent> allErrors = new ListAppender<>();
    private Logger logger;
    private List<Long> ids;

    @BeforeEach
    void setUp() {
        setUpProject();
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, fields, created_by, updated_by)
                select ?, 'SCREEN', 'S' || g, repeat('이름', 40) || g, lpad(g::text, 8, '0'),
                  jsonb_build_object('content', repeat('내용 ', 60)), ?, ? from generate_series(1, 1500) g""")
                .param(project).param(admin.id()).param(admin.id()).update();
        ids = jdbc.sql("select id from item where project_id = ? order by sort_key").param(project).query(Long.class).list();
        doCallRealMethod().doThrow(new IllegalStateException("db gone")).when(repo).items(any(), anyLong(), any(), anyCollection());
        logger = (Logger) LoggerFactory.getLogger(XlsxExporter.class);
        logs.start();
        logger.addAppender(logs);
        allErrors.start();
        ((Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME)).addAppender(allErrors);
    }

    @AfterEach
    void detach() {
        logger.detachAppender(logs);
        ((Logger) LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME)).detachAppender(allErrors);
    }

    private ExportSpec spec() {
        return new ExportSpec(project, ItemType.SCREEN, ids, List.of("code", "name", "fields.content"), Map.of());
    }

    private List<ILoggingEvent> errorEvents() {
        var out = new java.util.ArrayList<ILoggingEvent>();
        for (ILoggingEvent e : List.copyOf(allErrors.list)) if (e.getLevel() == Level.ERROR && e.getLoggerName().startsWith("req.")) out.add(e);
        return out;
    }

    /** The request thread may log after the client has seen the break. */
    private void awaitQuiet() {
        try {
            Thread.sleep(500);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private void assertLoggedAsError() {
        assertThat(logs.list).anySatisfy(e -> {
            assertThat(e.getLevel()).isEqualTo(Level.ERROR);
            assertThat(e.getFormattedMessage()).contains("project=" + project).contains("type=SCREEN").contains("rows written=1000 of 1500");
            assertThat(e.getThrowableProxy().getMessage()).isEqualTo("db gone");
        });
    }

    @Test
    void aFailureAfterTheFirstChunkIsLoggedAndRethrown() {
        var out = new ByteArrayOutputStream();
        assertThatThrownBy(() -> exporter.write(out, spec(), admin)).isInstanceOf(IllegalStateException.class).hasMessage("db gone");
        assertThat(out.size()).isGreaterThan(0); // bytes were already out: this is the case an error page cannot cover
        assertLoggedAsError();
    }

    @Test
    void overHttpTheResponseBreaksOffInsteadOfEndingAsAFile() {
        assertThatThrownBy(() -> admin().post("/api/projects/" + project + "/export",
                Map.of("type", "SCREEN", "itemIds", ids, "columns", List.of("code", "name", "fields.content"))))
                .isInstanceOf(IllegalStateException.class); // the HTTP client reports the body ended early (an IOException)
        assertLoggedAsError();
        awaitQuiet();
        // one failure, one application ERROR: the committed response gets no second "Unhandled error" from ApiErrorHandler
        assertThat(errorEvents()).hasSize(1);
    }
}
