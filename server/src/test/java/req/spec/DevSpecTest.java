package req.spec;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.baseline.BaselineService;
import req.baseline.ListChanges.Mark;
import req.baseline.ShownChanges;
import req.comment.CommentService;
import req.common.ApiException;
import req.item.Batch;
import req.item.FieldEdit;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.FieldType;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.spec.DevSpec.Part;
import req.spec.DevSpec.Section;
import req.spec.DevSpec.SpecItem;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * 개발 명세 of a BA 요구사항, a 프로그램 and a 테이블 in a project of their own:
 *
 * <pre>
 * RFP 요구사항 → 현업 요구사항 → BA 요구사항 → 화면, 프로그램, 컬럼 1 of the 테이블
 * 화면 uses 프로그램; 호출 프로그램 uses 프로그램; 프로그램 uses 하위 프로그램, 테이블 (CR), 인터페이스; 프로그램 tests 단위테스트;
 * 엔터티 maps to 테이블
 * </pre>
 */
class DevSpecTest extends IntegrationTest {

    @Autowired DevSpecService specs;
    @Autowired BaselineService baselines;
    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired CommentService comments;
    @Autowired UserDirectory directory;
    @Autowired DataSource dataSource;

    UserPrincipal admin;
    long p, biz;
    long goal, bizReq, ba, screen, program, callee, caller, table, column1, column2, iface, unitTest, entity;

    @BeforeEach
    void init() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("S" + UUID.randomUUID().toString().substring(0, 7).toUpperCase(), "개발 명세", null);
        biz = projects.createBiz(p, "SP", "명세 업무").id();
        goal = create(ItemType.GOAL, "GOAL-1", "목표", Map.of());
        bizReq = create(ItemType.BIZ_REQ, "REQ-H-1", "현업 요청", Map.of("fields.content", "고객 등급별 한도를 조회한다"));
        ba = create(ItemType.BA_REQ, "REQ-B-1", "한도 조회", Map.of("fields.content", "등급별 한도를 화면에서 조회한다"));
        screen = create(ItemType.SCREEN, "SCR-1", "한도 화면", Map.of());
        program = create(ItemType.PROGRAM, "PGM-1", "한도 조회 프로그램", Map.of("fields.source_path", "src/limit/Query.java"));
        callee = create(ItemType.PROGRAM, "PGM-2", "등급 공통", Map.of());
        caller = create(ItemType.PROGRAM, "PGM-0", "일괄 처리", Map.of());
        table = create(ItemType.TABLE, "TB_LIMIT", "한도", Map.of());
        column1 = child(table, "GRADE", "등급", Map.of("fields.data_type", "VARCHAR2"));
        column2 = child(table, "AMOUNT", "한도액", Map.of("fields.data_type", "NUMBER"));
        iface = create(ItemType.INTERFACE, "IF-1", "신용 조회", Map.of());
        unitTest = create(ItemType.UNIT_TEST, "UT-1", "한도 조회 시험", Map.of());
        entity = create(ItemType.ENTITY, "ENT-1", "한도", Map.of());
        link(LinkType.GOAL_REQ, goal, bizReq);
        link(LinkType.REFINES, bizReq, ba);
        link(LinkType.REQ_ITEM, ba, screen);
        link(LinkType.REQ_ITEM, ba, program);
        link(LinkType.REQ_ITEM, ba, column1);
        link(LinkType.USES, screen, program);
        link(LinkType.USES, caller, program);
        link(LinkType.USES, program, callee);
        link(LinkType.USES, program, table, "{\"crud\":\"CR\"}");
        link(LinkType.USES, program, iface);
        link(LinkType.TESTS, program, unitTest);
        link(LinkType.MAPS, entity, table);
    }

    private long create(ItemType type, String code, String name, Map<String, Object> fields) {
        return created(new NewItem(type, null, null, values(code, name, fields, true)));
    }

    private long child(long parent, String code, String name, Map<String, Object> fields) {
        return created(new NewItem(ItemType.TABLE_COLUMN, parent, null, values(code, name, fields, false)));
    }

    private Map<String, Object> values(String code, String name, Map<String, Object> fields, boolean withBiz) {
        var v = new java.util.HashMap<String, Object>(fields);
        v.put("code", code);
        v.put("name", name);
        if (withBiz) v.put("biz", biz);
        return v;
    }

    private long created(NewItem n) {
        var r = items.apply(admin, p, new Batch(List.of(n), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private void link(LinkType t, long from, long to) {
        link(t, from, to, "{}");
    }

    private void link(LinkType t, long from, long to, String attrs) {
        jdbc.sql("insert into link (project_id, link_type, from_id, to_id, attrs, created_by) values (?, ?, ?, ?, ?::jsonb, ?)")
                .param(p).param(t.name()).param(from).param(to).param(attrs).param(admin.id()).update();
    }

    private void delete(long id) {
        var r = items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
    }

    private static List<String> layout(DevSpec s) {
        return s.sections().stream().map(x -> x.part() + " " + x.type()).toList();
    }

    private static Section section(DevSpec s, Part part, ItemType type) {
        return s.sections().stream().filter(x -> x.part() == part && x.type() == type).findFirst()
                .orElseThrow(() -> new AssertionError("no " + part + " " + type + " in " + layout(s)));
    }

    private static List<String> codes(Section s) {
        return s.items().stream().map(i -> i.item().code()).toList();
    }

    private static List<String> codes(List<ItemDto> l) {
        return l.stream().map(ItemDto::code).toList();
    }

    private static SpecItem item(DevSpec s, long id) {
        return s.sections().stream().flatMap(x -> x.items().stream()).filter(i -> i.item().id() == id).findFirst()
                .orElseThrow(() -> new AssertionError("no item " + id));
    }

    private static List<Long> ids(DevSpec s) {
        return s.sections().stream().flatMap(x -> x.items().stream()).map(i -> i.item().id()).toList();
    }

    @Test
    void aBaRequirementHasItsRequirementsAboveAndWhatItAsksForBelow() {
        DevSpec s = specs.spec(ba, null);

        assertThat(s.root().item().id()).isEqualTo(ba);
        assertThat(s.root().item().fields()).containsKey("content");
        assertThat(layout(s)).containsExactly("ABOVE GOAL", "ABOVE BIZ_REQ", "BELOW SCREEN", "BELOW PROGRAM", "BELOW TABLE_COLUMN");
        assertThat(codes(section(s, Part.ABOVE, ItemType.BIZ_REQ))).containsExactly("REQ-H-1");
        assertThat(codes(section(s, Part.BELOW, ItemType.PROGRAM))).containsExactly("PGM-1");
        assertThat(codes(section(s, Part.BELOW, ItemType.TABLE_COLUMN))).containsExactly("GRADE");
        assertThat(item(s, screen).via()).extracting(DevSpec.Via::type, DevSpec.Via::up, DevSpec.Via::through)
                .containsExactly(tuple(LinkType.REQ_ITEM, false, null));
        assertThat(item(s, goal).via()).extracting(DevSpec.Via::type, DevSpec.Via::up, DevSpec.Via::through)
                .containsExactly(tuple(LinkType.GOAL_REQ, true, bizReq));
    }

    @Test
    void aProgramHasTheRequirementsAboveItsBaRequirementAndWhatItUsesBelowAndWhoCallsItLast() {
        DevSpec s = specs.spec(program, null);

        assertThat(layout(s)).containsExactly("ABOVE GOAL", "ABOVE BIZ_REQ", "ABOVE BA_REQ",
                "BELOW PROGRAM", "BELOW INTERFACE", "BELOW TABLE", "BELOW UNIT_TEST",
                "USED_BY SCREEN", "USED_BY PROGRAM");
        assertThat(codes(section(s, Part.ABOVE, ItemType.BA_REQ))).containsExactly("REQ-B-1");
        assertThat(item(s, ba).item().fields()).containsKey("content");
        assertThat(codes(section(s, Part.BELOW, ItemType.PROGRAM))).containsExactly("PGM-2");
        assertThat(codes(section(s, Part.USED_BY, ItemType.PROGRAM))).containsExactly("PGM-0");
        SpecItem t = item(s, table);
        assertThat(t.via()).extracting(DevSpec.Via::type, DevSpec.Via::up).containsExactly(tuple(LinkType.USES, false));
        assertThat(t.via().get(0).attrs()).containsEntry("crud", "CR");
        assertThat(codes(t.children())).containsExactly("GRADE", "AMOUNT");
        assertThat(t.children().get(1).fields()).containsEntry("data_type", "NUMBER");
        assertThat(item(s, screen).children()).isEmpty();
    }

    @Test
    void aProgramHasItsProcessSpecAboveAndTheRequirementsAboveThatAndTheProcessSpecHasItsProgramsBelow() {
        long order = create(ItemType.BA_REQ, "REQ-B-2", "주문 흐름", Map.of("fields.content", "주문을 접수하고 확인한다"));
        long process = create(ItemType.PROCESS, "PRC-1", "주문 접수 처리", Map.of("fields.summary", "접수부터 확인까지"));
        long intake = create(ItemType.PROGRAM, "PGM-7", "주문 접수", Map.of());
        link(LinkType.REQ_ITEM, order, process);
        link(LinkType.DESCRIBES, process, intake);
        link(LinkType.DESCRIBES, process, program);

        DevSpec s = specs.spec(intake, null);
        assertThat(layout(s)).containsExactly("ABOVE BA_REQ", "ABOVE PROCESS");
        assertThat(item(s, process).via()).extracting(DevSpec.Via::type, DevSpec.Via::up, DevSpec.Via::through)
                .containsExactly(tuple(LinkType.DESCRIBES, true, null));
        assertThat(item(s, process).item().fields()).containsEntry("summary", "접수부터 확인까지");
        assertThat(item(s, order).via()).extracting(DevSpec.Via::type, DevSpec.Via::up, DevSpec.Via::through)
                .containsExactly(tuple(LinkType.REQ_ITEM, true, process));

        DevSpec ofProcess = specs.spec(process, null);
        assertThat(layout(ofProcess)).containsExactly("ABOVE BA_REQ", "BELOW PROGRAM");
        assertThat(codes(section(ofProcess, Part.BELOW, ItemType.PROGRAM))).containsExactly("PGM-1", "PGM-7");
        assertThat(layout(specs.spec(program, null))).contains("ABOVE PROCESS", "ABOVE BA_REQ");
    }

    @Test
    void aTableHasItsColumnsAndTheRequirementsOfItsColumnsAbove() {
        DevSpec s = specs.spec(table, null);

        assertThat(codes(s.root().children())).containsExactly("GRADE", "AMOUNT");
        assertThat(layout(s)).containsExactly("ABOVE GOAL", "ABOVE BIZ_REQ", "ABOVE BA_REQ", "BELOW ENTITY", "USED_BY PROGRAM");
        assertThat(item(s, ba).via()).extracting(DevSpec.Via::type, DevSpec.Via::up, DevSpec.Via::through)
                .containsExactly(tuple(LinkType.REQ_ITEM, true, column1));
        assertThat(item(s, entity).via()).extracting(DevSpec.Via::type, DevSpec.Via::up).containsExactly(tuple(LinkType.MAPS, true));
    }

    @Test
    void theTemplatesLabelEachItemAsItsOwn업무SeesIt() {
        templates.addBizField(admin, p, ItemType.PROGRAM, biz, "배포 단위", FieldType.TEXT, Map.of(), false);
        DevSpec s = specs.spec(ba, null);

        var program = s.templates().stream().filter(t -> t.template().type() == ItemType.PROGRAM).toList();
        assertThat(program).extracting(DevSpec.Template::bizId).containsExactly(biz);
        assertThat(program.get(0).template().fields()).extracting(f -> f.label()).contains("소스 위치", "배포 단위");
        assertThat(s.templates()).extracting(t -> t.template().type()).contains(ItemType.BA_REQ, ItemType.GOAL, ItemType.TABLE_COLUMN);
    }

    /** F1 (re-walk 5): what a 개발자 builds against, since the 설계 확정 기준선, on the one page. */
    @Test
    void againstA기준선_eachFieldColumnAndDocumentThatChangedSinceIsMarked_andAColumnRemovedSinceIsNamed() {
        long baseline = baselines.create(admin, p, "설계 확정", null, null).id();
        items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(program, "fields.source_path", "src/limit/QueryV2.java"),
                new FieldEdit(column1, "fields.data_type", "CHAR(2)")), List.of(), List.of(), List.of()));
        long column3 = child(table, "LIMIT_DT", "한도일자", Map.of("fields.data_type", "DATE"));
        delete(column2);
        jdbc.sql("insert into doc (item_id, readable, readable_seq) values (?, ?::jsonb, 1)").param(iface)
                .param("{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"전문 길이 200\"}]}]}")
                .update();

        assertThat(specs.spec(program, null).baseline()).as("asked for none").isNull();
        ShownChanges since = specs.spec(program, baseline).baseline();
        assertThat(since.baseline().id()).isEqualTo(baseline);
        assertThat(since.items().keySet()).containsExactlyInAnyOrder(program, column1, column3, iface);
        ShownChanges.Shown root = since.items().get(program);
        assertThat(root.mark()).isEqualTo(Mark.CHANGED);
        assertThat(root.cells()).containsExactly("fields.source_path");
        assertThat(root.before().fields().get("source_path")).as("the value then").isEqualTo("src/limit/Query.java");
        assertThat(since.items().get(column1).cells()).containsExactly("fields.data_type");
        assertThat(since.items().get(column1).before().fields().get("data_type")).isEqualTo("VARCHAR2");
        assertThat(since.items().get(column3).mark()).isEqualTo(Mark.ADDED);
        assertThat(since.items().get(iface).document()).as("it gained a document").isTrue();
        assertThat(since.items().get(iface).cells()).isEmpty();
        assertThat(since.gone().get(table)).extracting(ItemLabel::code).containsExactly("AMOUNT");

        long other = projects.createBiz(p, "SQ", "다른 업무").id();
        long scoped = baselines.create(admin, p, "명세 업무만", null, List.of(biz)).id();
        long newcomer = create(ItemType.TABLE, "TB_NEW", "새 테이블", Map.of());
        items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(newcomer, "biz", other)), List.of(), List.of(), List.of()));
        link(LinkType.USES, program, newcomer);
        assertThat(specs.spec(program, scoped).baseline().items().get(newcomer).mark()).as("its 업무 is not in the 기준선").isEqualTo(Mark.OUTSIDE);
    }

    @Test
    void deletedItemsAndDeletedChildrenAreLeftOut() {
        delete(unitTest);
        delete(column2);

        DevSpec s = specs.spec(program, null);
        assertThat(ids(s)).doesNotContain(unitTest);
        assertThat(layout(s)).doesNotContain("BELOW UNIT_TEST");
        assertThat(codes(item(s, table).children())).containsExactly("GRADE");

        delete(program);
        assertThatThrownBy(() -> specs.spec(program, null)).isInstanceOfSatisfying(ApiException.class,
                e -> assertThat(e.status().value()).isEqualTo(404));
    }

    @Test
    void anItemNoOneCanReadIsLeftOut() {
        long other = create(ItemType.TABLE, "TB_GONE", "지운 테이블", Map.of());
        long orphan = child(other, "GONE_COL", "지운 컬럼", Map.of());
        link(LinkType.REQ_ITEM, ba, orphan);
        assertThat(ids(specs.spec(ba, null))).contains(orphan);

        delete(other);
        assertThat(jdbc.sql("select deleted_at is null from item where id = ?").param(orphan).query(Boolean.class).single())
                .as("the column itself is not deleted, only its table").isFalse();
        assertThat(ids(specs.spec(ba, null))).doesNotContain(orphan);
    }

    @Test
    void everyoneSignedInReadsItAndNoOneElse() {
        TestResponse anon = anon().get("/api/items/" + program + "/spec");
        assertThat(anon.status()).isEqualTo(401);

        TestResponse viewer = user(Role.VIEWER).get("/api/items/" + program + "/spec");
        assertThat(viewer.status()).isEqualTo(200);
        JsonNode j = viewer.json();
        assertThat(j.path("root").path("item").path("code").asString()).isEqualTo("PGM-1");
        assertThat(j.path("sections").valueStream().map(x -> x.path("part").asString() + " " + x.path("type").asString()).toList())
                .contains("ABOVE BA_REQ", "BELOW TABLE", "USED_BY SCREEN");
    }

    @Test
    void eachItemCarriesItsOpen영향확인ReasonsAndOpenComments() {
        jdbc.sql("insert into impact_flag (item_id, source_id, project_id, item_type, actor_id, at) values (?, ?, ?, 'PROGRAM', ?, ?)")
                .param(callee).param(table).param(p).param(admin.id()).param(java.sql.Timestamp.from(Instant.parse("2026-11-20T01:00:00Z")))
                .update();
        comments.create(admin, callee, null, "공통 모듈 확인 필요");
        comments.create(admin, column1, "fields.data_type", "길이 확인");

        DevSpec s = specs.spec(program, null);
        assertThat(s.impact().get(callee)).extracting(r -> r.source().code()).containsExactly("TB_LIMIT");
        assertThat(s.impact()).doesNotContainKey(program);
        assertThat(s.openComments()).containsEntry(callee, 1).containsEntry(column1, 1).doesNotContainKey(program);
        assertThat(s.reqLinked()).contains(program, screen, column1).doesNotContain(callee, table);
    }

    /** D1, W1 finding 7: each 질문 on the page says how many threads its item or field has open, and opens them. */
    @Test
    void eachItemCarriesItsOpenThreadsByField() {
        comments.create(admin, callee, null, "공통 모듈 확인 필요");
        comments.create(admin, column1, "fields.data_type", "길이 확인");
        comments.create(admin, column1, "fields.data_type", "바이트인가요");

        DevSpec s = specs.spec(program, null);
        assertThat(s.openThreads()).containsEntry(callee, Map.of("_row", 1)).containsEntry(column1, Map.of("fields.data_type", 2))
                .doesNotContainKey(program);
    }

    /** D1, F29: a 화면's drawing, as its 문서 tab last sent it, comes with its document for the page to draw. */
    @Test
    void aScreensDocumentComesWithItsDrawing() {
        jdbc.sql("insert into doc (item_id, readable, text, markdown, readable_seq, drawing) values (?, ?::jsonb, '', '', 1, ?::jsonb)")
                .param(screen).param("{\"type\":\"doc\",\"content\":[{\"type\":\"screenDrawing\"}]}")
                .param("[{\"id\":1,\"kind\":\"button\",\"x\":10,\"y\":20,\"w\":80,\"h\":30,\"z\":0,\"text\":\"조회\",\"picture\":null}]")
                .update();

        Map<String, Object> copy = specs.spec(screen, null).documents().get(screen);
        assertThat(copy).containsKeys("doc", "text");
        assertThat((List<?>) copy.get("drawing")).singleElement().satisfies(e -> assertThat(((Map<?, ?>) e).get("text")).isEqualTo("조회"));
    }

    /**
     * One snapshot: a comment that commits while the read waits on the comment table is not counted, though that table
     * is read after the wait. The read is held by a lock on comment_thread taken first.
     */
    @Test
    void oneReadIsOneSnapshotEvenWhenAWriteCommitsDuringIt() throws Exception {
        try (Connection lock = raw(); Connection watch = raw(); var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            lock.setAutoCommit(false);
            try (Statement st = lock.createStatement()) {
                st.execute("lock table comment_thread in access exclusive mode");
            }
            Future<DevSpec> during = pool.submit(() -> specs.spec(program, null));
            long until = System.nanoTime() + 10_000_000_000L;
            while (waitingCommentReads(watch) == 0 && System.nanoTime() < until) Thread.sleep(10);
            assertThat(waitingCommentReads(watch)).as("the read waits on the comment threads").isEqualTo(1);
            try (Statement st = lock.createStatement()) {
                st.execute("insert into comment_thread (project_id, item_id, created_by) values (" + p + ", " + callee + ", " + admin.id() + ")");
                st.execute("insert into comment (thread_id, author_id, body) select max(id), " + admin.id() + ", '그 사이' from comment_thread");
            }
            lock.commit();

            assertThat(during.get(30, TimeUnit.SECONDS).openComments()).doesNotContainKey(callee);
        }
        assertThat(specs.spec(program, null).openComments()).containsEntry(callee, 1);
    }

    private Connection raw() throws SQLException {
        var h = dataSource.unwrap(com.zaxxer.hikari.HikariDataSource.class);
        return DriverManager.getConnection(h.getJdbcUrl(), h.getUsername(), h.getPassword());
    }

    private static int waitingCommentReads(Connection c) throws SQLException {
        try (Statement st = c.createStatement();
                ResultSet rs = st.executeQuery("select count(*) from pg_stat_activity where wait_event_type = 'Lock' "
                        + "and query like '%comment_thread%' and pid <> pg_backend_pid()")) {
            rs.next();
            return rs.getInt(1);
        }
    }
}
