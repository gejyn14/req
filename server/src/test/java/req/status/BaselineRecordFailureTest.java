package req.status;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import req.auth.UserDirectory;
import req.baseline.BaselineService;
import req.baseline.BaselineView;
import req.project.ProjectService;
import req.support.IntegrationTest;

/** The 현황 read a 기준선 takes fails in the database: the 기준선 is still taken, without its numbers, and the failure is logged. */
class BaselineRecordFailureTest extends IntegrationTest {

    @MockitoSpyBean StatusService status;
    @Autowired BaselineService baselines;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private final ListAppender<ILoggingEvent> logs = new ListAppender<>();
    private Logger logger;

    @BeforeEach
    void attach() {
        logger = (Logger) LoggerFactory.getLogger(StatusRecorder.class);
        logs.start();
        logger.addAppender(logs);
    }

    @AfterEach
    void detach() {
        logger.detachAppender(logs);
    }

    @Test
    void a기준선WhoseStatusReadFailsIsStillTaken_andTheFailureLogged() {
        long p = projects.createProject("F" + UUID.randomUUID().toString().substring(0, 8), "기준선 실패", null);
        var admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        // a failed statement aborts the 기준선's own transaction, as a real read failure would
        doAnswer(i -> jdbc.sql("select 1 / 0").query(Integer.class).single()).when(status).numbers(eq(p), any());

        BaselineView b = baselines.create(admin, p, "현황 없이", null, null);

        assertThat(jdbc.sql("select count(*) from baseline where id = ?").param(b.id()).query(Long.class).single()).isOne();
        assertThat(jdbc.sql("select count(*) from status_record where baseline_id = ?").param(b.id()).query(Long.class).single()).isZero();
        assertThat(logs.list).filteredOn(e -> e.getLevel() == Level.ERROR).singleElement()
                .satisfies(e -> assertThat(e.getFormattedMessage()).contains("기준선 " + b.id()).contains("project " + p));
    }
}
