package req.matrix;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.zip.GZIPInputStream;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.meta.FieldType;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/** GET /api/projects/{p}/trace-matrix: what a client of the endpoint reads, built from items and links made through the API. */
class TraceMatrixApiTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired TraceMatrixService matrices;
    @Autowired UserDirectory directory;
    @Autowired DataSource dataSource;

    private UserPrincipal admin;
    private long p;
    private long mg;
    private long ac;

    @BeforeEach
    void project() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("M" + UUID.randomUUID().toString().substring(0, 8), "추적표", null);
        mg = projects.createBiz(p, "MG", "증거금").id();
        ac = projects.createBiz(p, "AC", "회계").id();
    }

    private long create(ItemType type, Long parent, Map<String, Object> values) {
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    /** An item with every default required field filled, so it is not 문서화 미완료. */
    private long documented(ItemType type, String code, String biz) {
        Map<String, Object> v = new HashMap<>(Map.of("code", code, "name", code + " 이름", "biz", biz));
        switch (type) {
            case GOAL -> {}
            case BIZ_REQ, BA_REQ -> v.put("fields.content", "내용");
            case SCREEN -> v.putAll(Map.of("fields.screen_type", "조회", "fields.content", "내용"));
            case PROGRAM -> v.putAll(Map.of("fields.program_type", "온라인", "fields.description", "설명"));
            case UNIT_TEST -> v.putAll(Map.of("fields.scenario", "시나리오", "fields.expected", "결과"));
            default -> throw new IllegalArgumentException(type.name());
        }
        return create(type, null, v);
    }

    private void link(LinkType type, long from, long to) {
        links.add(admin, type, from, to, Map.of());
    }

    private void delete(long id) {
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of()));
    }

    private JsonNode matrix() {
        TestResponse r = admin().get("/api/projects/" + p + "/trace-matrix");
        assertThat(r.status()).isEqualTo(200);
        return r.json();
    }

    private static List<Long> ids(JsonNode array) {
        List<Long> out = new ArrayList<>();
        array.forEach(n -> out.add(n.asLong()));
        return out;
    }

    private static List<Long> gap(JsonNode m, Gap g) {
        for (JsonNode l : m.path("gaps")) if (l.path("gap").asString().equals(g.name())) return ids(l.path("ids"));
        throw new AssertionError("no gap " + g);
    }

    @Test
    void aTracedChainIsOneRowWithItsItemsNamed() {
        long goal = documented(ItemType.GOAL, "GOAL-1", "MG");
        long biz = documented(ItemType.BIZ_REQ, "REQ-H-1", "MG");
        long ba = documented(ItemType.BA_REQ, "REQ-B-1", "MG");
        long screen = documented(ItemType.SCREEN, "SCR-1", "MG");
        long program = documented(ItemType.PROGRAM, "PGM-1", "MG");
        long test = documented(ItemType.UNIT_TEST, "UT-1", "MG");
        link(LinkType.GOAL_REQ, goal, biz);
        link(LinkType.REFINES, biz, ba);
        link(LinkType.REQ_ITEM, ba, screen);
        link(LinkType.REQ_ITEM, ba, program);
        link(LinkType.TESTS, program, test);

        JsonNode m = matrix();

        assertThat(m.path("at").asString()).isEqualTo(clock.instant().toString());
        assertThat(m.path("rows")).hasSize(1);
        JsonNode row = m.path("rows").get(0);
        assertThat(List.of(row.path("goal").asLong(), row.path("biz").asLong(), row.path("req").asLong())).containsExactly(goal, biz, ba);
        assertThat(ids(row.path("cells").path("SCREEN"))).containsExactly(screen);
        assertThat(ids(row.path("cells").path("PROGRAM"))).containsExactly(program);
        assertThat(ids(row.path("tests"))).containsExactly(test);
        JsonNode s = m.path("items").path(String.valueOf(screen));
        assertThat(s.path("code").asString()).isEqualTo("SCR-1");
        assertThat(s.path("origin").asString()).isEqualTo("변경");
        assertThat(s.path("bizId").asLong()).isEqualTo(mg);
        assertThat(m.path("columns").get(1).path("label").asString()).isEqualTo("화면");
        assertThat(gap(m, Gap.UNTESTED)).containsExactly(screen);
        assertThat(gap(m, Gap.UNDOCUMENTED)).isEmpty();
    }

    @Test
    void deletedItemsAndTheChildrenOfDeletedItemsAreLeftOut() {
        long biz = documented(ItemType.BIZ_REQ, "REQ-H-1", "MG");
        long ba = documented(ItemType.BA_REQ, "REQ-B-1", "MG");
        long other = documented(ItemType.BA_REQ, "REQ-B-2", "MG");
        long screen = documented(ItemType.SCREEN, "SCR-1", "MG");
        long table = create(ItemType.TABLE, null, Map.of("code", "TBL-1", "origin", "신규"));
        long column = create(ItemType.TABLE_COLUMN, table, Map.of("code", "COL-1", "origin", "신규"));
        link(LinkType.REFINES, biz, ba);
        link(LinkType.REQ_ITEM, other, screen);
        link(LinkType.REQ_ITEM, other, column);
        delete(ba);
        delete(screen);
        delete(table);

        JsonNode m = matrix();

        assertThat(m.path("rows")).hasSize(2);
        assertThat(m.path("rows").get(0).path("req").isNull()).isTrue();
        assertThat(m.path("rows").get(1).path("cells").isEmpty()).isTrue();
        assertThat(gap(m, Gap.BIZ_WITHOUT_BA)).containsExactly(biz);
        assertThat(gap(m, Gap.BA_WITHOUT_DELIVERABLE)).containsExactly(other);
        assertThat(m.path("items").has(String.valueOf(column))).isFalse();
        assertThat(gap(m, Gap.NEW_WITHOUT_REQ)).isEmpty();
    }

    @Test
    void anItemIsUndocumentedWhenARequiredFieldItsUpmuShowsIsEmpty() {
        String added = templates.addBizField(admin, p, ItemType.SCREEN, ac, "회계 화면 번호", FieldType.TEXT, Map.of(), true).key();
        templates.setHidden(admin, p, ItemType.SCREEN, ac, Set.of("content"));
        long full = documented(ItemType.SCREEN, "SCR-1", "MG");
        long noContent = create(ItemType.SCREEN, null, Map.of("code", "SCR-2", "biz", "MG", "fields.screen_type", "조회"));
        long acHidden = create(ItemType.SCREEN, null, Map.of("code", "SCR-3", "biz", "AC", "fields.screen_type", "조회", "fields." + added, "A1"));
        long acMissingAdded = create(ItemType.SCREEN, null, Map.of("code", "SCR-4", "biz", "AC", "fields.screen_type", "조회"));
        long noBiz = create(ItemType.SCREEN, null, Map.of("code", "SCR-5", "fields.screen_type", "조회", "fields.content", "내용"));
        long cleared = documented(ItemType.SCREEN, "SCR-6", "MG");
        var edit = new FieldEdit(cleared, "fields.content", null);
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(edit), List.of(), List.of(), List.of())).rejected()).isEmpty();

        List<Long> undocumented = gap(matrix(), Gap.UNDOCUMENTED);

        assertThat(undocumented).containsExactlyInAnyOrder(noContent, acMissingAdded, cleared);
        assertThat(undocumented).doesNotContain(full, acHidden, noBiz);
    }

    @Test
    void theAnswerIsGzippedForAClientThatTakesIt() throws Exception {
        documented(ItemType.BIZ_REQ, "REQ-H-1", "MG");
        String path = "/api/projects/" + p + "/trace-matrix";

        TestResponse zipped = admin().get(path, Map.of("Accept-Encoding", "gzip"));
        TestResponse plain = admin().get(path, Map.of("Accept-Encoding", "identity"));

        assertThat(zipped.header("Content-Encoding")).isEqualTo("gzip");
        assertThat(plain.header("Content-Encoding")).isEmpty();
        try (var in = new GZIPInputStream(new ByteArrayInputStream(zipped.body()))) {
            JsonNode unzipped = jsonMapper.readTree(in.readAllBytes());
            assertThat(unzipped).isEqualTo(plain.json());
            assertThat(unzipped.path("rows")).hasSize(1);
        }
    }

    @Test
    void oneBuildReadsOneSnapshotEvenWhenWritesCommitBetweenItsReads() throws Exception {
        long ba = documented(ItemType.BA_REQ, "REQ-B-1", "MG");
        long screen = documented(ItemType.SCREEN, "SCR-1", "MG");
        try (Connection lock = raw(); Connection watch = raw(); var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            lock.setAutoCommit(false);
            try (Statement st = lock.createStatement()) {
                st.execute("lock table link in access exclusive mode");
            }
            Future<TraceMatrixView> during = pool.submit(() -> matrices.view(p));
            long until = System.nanoTime() + 10_000_000_000L;
            while (waitingLinkReads(watch) == 0 && System.nanoTime() < until) Thread.sleep(10);
            assertThat(waitingLinkReads(watch)).as("the build has read the items and waits to read the links").isEqualTo(1);
            try (Statement st = lock.createStatement()) {
                st.execute("insert into link (project_id, link_type, from_id, to_id, created_by) values (" + p + ", 'REQ_ITEM', " + ba + ", "
                        + screen + ", " + admin.id() + ")");
                st.execute("update item set fields = '{}' where id = " + screen);
            }
            lock.commit();

            TraceMatrixView v = during.get();
            assertThat(v.rows().get(0).cells()).isEmpty();
            assertThat(gap(v, Gap.UNDOCUMENTED)).doesNotContain(screen);
        }
        TraceMatrixView after = matrices.view(p);
        assertThat(after.rows().get(0).cells()).containsKey(ItemType.SCREEN);
        assertThat(gap(after, Gap.UNDOCUMENTED)).contains(screen);
    }

    private static List<Long> gap(TraceMatrixView v, Gap g) {
        return v.gaps().stream().filter(l -> l.gap() == g).findFirst().orElseThrow().ids();
    }

    private Connection raw() throws SQLException {
        var h = dataSource.unwrap(com.zaxxer.hikari.HikariDataSource.class);
        return DriverManager.getConnection(h.getJdbcUrl(), h.getUsername(), h.getPassword());
    }

    private static int waitingLinkReads(Connection c) throws SQLException {
        try (Statement st = c.createStatement();
                ResultSet rs = st.executeQuery("select count(*) from pg_stat_activity where wait_event_type = 'Lock' "
                        + "and query like 'select link_type, from_id, to_id from link%' and pid <> pg_backend_pid()")) {
            rs.next();
            return rs.getInt(1);
        }
    }
}
