package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import com.zaxxer.hikari.HikariDataSource;
import java.io.ByteArrayInputStream;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.stream.IntStream;
import java.util.zip.GZIPInputStream;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * GET of a list when many come at once, as every viewer of a list does on a {@code reload} (a batch above 500 items):
 * they share one read of the list and one gzip of its JSON, instead of a read and a gzip each.
 */
class ListLoadTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired DataSource dataSource;

    private long projectWithScreens(int n) {
        long p = projects.createProject("L" + uniqueLogin().substring(1, 9), "목록 읽기", null);
        var admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        List<NewItem> news = IntStream.range(0, n).mapToObj(i -> new NewItem(ItemType.SCREEN, null, null, Map.of("name", "화면 " + i))).toList();
        BatchResult r = items.apply(admin, p, new Batch(news, List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return p;
    }

    /** A connection of its own, outside the application's pool. */
    private Connection raw() throws SQLException {
        HikariDataSource h = dataSource.unwrap(HikariDataSource.class);
        return DriverManager.getConnection(h.getJdbcUrl(), h.getUsername(), h.getPassword());
    }

    /** List reads of the project waiting on a lock of the item table. */
    private static int waitingListReads(Connection c, long project) throws SQLException {
        try (Statement st = c.createStatement();
                ResultSet rs = st.executeQuery("select count(*) from pg_stat_activity where wait_event_type = 'Lock' "
                        + "and query like 'select i.id, i.item_type%order by i.sort_key, i.id%' and pid <> pg_backend_pid()")) {
            rs.next();
            return rs.getInt(1);
        }
    }

    @Test
    void loadsOfOneListThatComeTogetherShareOneRead() throws Exception {
        long p = projectWithScreens(3);
        TestSession s = admin();
        String path = "/api/projects/" + p + "/items?type=SCREEN";
        TestResponse alone = s.get(path);
        assertThat(alone.status()).isEqualTo(200);

        try (Connection lock = raw(); Connection watch = raw(); ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor()) {
            lock.setAutoCommit(false);
            try (Statement st = lock.createStatement()) {
                st.execute("lock table item in access exclusive mode");
            }
            List<Future<TestResponse>> loads = IntStream.range(0, 6).mapToObj(i -> pool.submit(() -> s.get(path))).toList();
            long until = System.nanoTime() + 10_000_000_000L;
            while (waitingListReads(watch, p) == 0 && System.nanoTime() < until) Thread.sleep(20);
            Thread.sleep(700); // the other five have come by now
            int waiting = waitingListReads(watch, p);
            lock.rollback();
            assertThat(waiting).as("list reads waiting for the item table").isEqualTo(1);
            for (Future<TestResponse> f : loads) {
                TestResponse r = f.get();
                assertThat(r.status()).isEqualTo(200);
                assertThat(r.json()).isEqualTo(alone.json());
            }
        }
    }

    @Test
    void aBrowserGetsTheListGzippedAndOtherClientsGetItPlain() throws Exception {
        long p = projectWithScreens(40);
        TestSession s = admin();
        String path = "/api/projects/" + p + "/items?type=SCREEN";
        TestResponse plain = s.get(path);
        assertThat(plain.status()).isEqualTo(200);
        assertThat(plain.header("Content-Type")).startsWith("application/json");
        assertThat(plain.header("Content-Encoding")).isEmpty();
        assertThat(plain.json().path("items")).hasSize(40);

        TestResponse gz = s.get(path, Map.of("Accept-Encoding", "gzip, deflate, br"));
        assertThat(gz.status()).isEqualTo(200);
        assertThat(gz.header("Content-Type")).startsWith("application/json");
        assertThat(gz.header("Content-Encoding")).isEqualTo("gzip");
        assertThat(gz.header("Vary")).containsIgnoringCase("accept-encoding");
        JsonNode unzipped;
        try (var in = new GZIPInputStream(new ByteArrayInputStream(gz.body()))) {
            unzipped = jsonMapper.readTree(in.readAllBytes());
        }
        assertThat(unzipped).isEqualTo(plain.json());

        // gzip;q=0 refuses it.
        assertThat(s.get(path, Map.of("Accept-Encoding", "gzip;q=0")).header("Content-Encoding")).isEmpty();
    }
}
