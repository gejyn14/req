package req.status;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import org.dhatim.fastexcel.reader.CellType;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.Row;
import org.dhatim.fastexcel.reader.Sheet;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.flow.Action;
import req.flow.WorkflowService;
import req.impact.ImpactService;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.matrix.Gap;
import req.matrix.GapActions;
import req.meta.FieldType;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/**
 * The 현황 and the 주간 보고 over REST, against a project whose numbers are known: two 업무, eight requirements moved
 * through the flow, six links (one across the 업무), five 산출물, two 영향확인 flags of which one is cleared.
 */
class StatusTest extends IntegrationTest {

    private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired WorkflowService workflow;
    @Autowired ImpactService impact;
    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired StatusRecorder recorder;
    @Autowired GapActions gapActions;
    @Autowired UserDirectory directory;
    @Autowired List<LaneHandler> lanes;
    @Autowired ApplicationContext context;

    private Instant before;
    private LocalDate monday;
    private long p;
    private long sa;
    private long sb;
    private long system;
    private UserPrincipal admin;
    private UserPrincipal biz;
    private UserPrincipal ba;
    private UserPrincipal viewer;
    private final Map<Long, TestSession> sessions = new HashMap<>();
    private final Map<String, Long> ids = new HashMap<>();

    /**
     * On a Wednesday after V25 began (so its 영향확인 발생 is on record): 현업 h1 작성중, h2 분석중 (refined by b2 to b4), h3
     * 반려 in 현황 가 and h4 제출 in 현황 나; BA b1 작성중, b2 확인요청, b3 확인완료, b4 보완요청, all in 현황 가. b3 names
     * screen1 (현행, so 변경). screen2, screen3 (in the 현행 시스템) and the programs miss required fields; h2 and b3 have
     * their content. Program2 (가) and program1 (나) use the 신규 table t1, whose rename flags both; program1 is cleared.
     */
    @BeforeEach
    void setUp() {
        before = clock.instant();
        LocalDate wednesday = LocalDate.ofInstant(before, SEOUL).plusWeeks(1).with(TemporalAdjusters.nextOrSame(DayOfWeek.WEDNESDAY));
        monday = wednesday.with(DayOfWeek.MONDAY);
        clock.set(wednesday.atTime(10, 0).atZone(SEOUL).toInstant());
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("S" + UUID.randomUUID().toString().substring(0, 8), "현황", null);
        sa = projects.createBiz(p, "SA", "현황 가").id();
        sb = projects.createBiz(p, "SB", "현황 나").id();
        system = projects.createSystem(p, "현행 가").id();
        biz = person(Role.BUSINESS);
        ba = person(Role.BA, sa, sb);
        viewer = person(Role.VIEWER);

        create(biz, "h1", ItemType.BIZ_REQ, "SA", Map.of());
        create(biz, "h2", ItemType.BIZ_REQ, "SA", Map.of("fields.content", "한도를 조회한다"));
        create(biz, "h3", ItemType.BIZ_REQ, "SA", Map.of("fields.content", "한도를 늘린다"));
        create(biz, "h4", ItemType.BIZ_REQ, "SB", Map.of("fields.content", "한도를 줄인다"));
        for (String h : List.of("h2", "h3", "h4")) act(biz, h, Action.SUBMIT, null);
        act(ba, "h3", Action.REJECT, "근거가 없습니다");
        create(ba, "b1", ItemType.BA_REQ, "SA", Map.of());
        create(ba, "b2", ItemType.BA_REQ, "SA", Map.of("fields.content", "한도 기준"));
        create(ba, "b3", ItemType.BA_REQ, "SA", Map.of("fields.content", "등급별 한도"));
        create(ba, "b4", ItemType.BA_REQ, "SA", Map.of("fields.content", "한도 단위"));
        for (String b : List.of("b2", "b3", "b4")) links.add(admin, LinkType.REFINES, ids.get("h2"), ids.get(b), Map.of());
        drain();
        for (String b : List.of("b2", "b3", "b4")) act(ba, b, Action.REQUEST_CONFIRM, null);
        act(biz, "b3", Action.CONFIRM, null);
        act(biz, "b4", Action.ASK_REVISION, "단위를 적어 주세요");
        // Emptied once handed over, as a Phase 1 import can leave a requirement: 문서화 미완료 still counts them.
        jdbc.sql("update item set fields = fields - 'content' where id = any(?)")
                .param(new Long[] {ids.get("h3"), ids.get("h4"), ids.get("b2"), ids.get("b4")}).update();

        create(ba, "screen1", ItemType.SCREEN, "SA", Map.of("fields.screen_type", "조회", "fields.content", "한도 조회 화면"));
        create(ba, "screen2", ItemType.SCREEN, "SA", Map.of());
        create(ba, "screen3", ItemType.SCREEN, "SA", Map.of("system", system));
        create(ba, "program1", ItemType.PROGRAM, "SB", Map.of());
        create(ba, "program2", ItemType.PROGRAM, "SA", Map.of());
        create(ba, "t1", ItemType.TABLE, "SA", Map.of("origin", "NEW"));
        links.add(admin, LinkType.REQ_ITEM, ids.get("b3"), ids.get("screen1"), Map.of());
        links.add(admin, LinkType.USES, ids.get("program2"), ids.get("t1"), Map.of("crud", "R"));
        links.add(admin, LinkType.USES, ids.get("program1"), ids.get("t1"), Map.of("crud", "R"));
        drain();
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(new FieldEdit(ids.get("t1"), "name", "바뀐 테이블")), List.of(), List.of(),
                List.of())).rejected()).isEmpty();
        drain();
        clock.advance(Duration.ofSeconds(1));
        impact.acknowledge(admin, ids.get("program1"));
        drain();
    }

    @AfterEach
    void restoreClock() {
        clock.set(before.plusSeconds(60));
    }

    private UserPrincipal person(Role role, Long... bizIds) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        if (bizIds.length > 0) projects.assignBiz(id, Set.of(bizIds));
        directory.invalidate(id);
        return directory.principal(id);
    }

    private TestSession session(UserPrincipal u) {
        return sessions.computeIfAbsent(u.id(), id -> {
            if (id == admin.id()) return admin();
            TestSession s = anon();
            assertThat(s.post("/api/auth/login", Map.of("login", u.login(), "password", PW)).status()).isEqualTo(200);
            return s;
        });
    }

    private long create(UserPrincipal u, String key, ItemType type, String bizCode, Map<String, Object> more) {
        Map<String, Object> values = new HashMap<>(Map.of("name", key + " " + type.label(), "biz", bizCode));
        values.putAll(more);
        clock.advance(Duration.ofSeconds(1));
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        ids.put(key, r.createdIds().getFirst());
        return r.createdIds().getFirst();
    }

    private void act(UserPrincipal u, String key, Action a, String text) {
        clock.advance(Duration.ofSeconds(1));
        long id = ids.get(key);
        workflow.act(u, id, a, text, jdbc.sql("select status from item where id = ?").param(id).query(String.class).single(), null);
        drain();
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    private JsonNode get(UserPrincipal u, String path) {
        TestResponse r = session(u).get(path);
        assertThat(r.status()).as(path).isEqualTo(200);
        return r.json();
    }

    private String bizName(JsonNode id) {
        return id.isNull() ? "-" : id.asLong() == sa ? "SA" : id.asLong() == sb ? "SB" : "?" + id.asLong();
    }

    /** "업무 TYPE status count" per status count, sorted. */
    private List<String> statuses(JsonNode v) {
        List<String> out = new ArrayList<>();
        v.path("statuses").forEach(s -> out.add(bizName(s.path("bizId")) + " " + s.path("type").asString() + " " + s.path("status").asString() + " "
                + s.path("count").asInt()));
        return out.stream().sorted().toList();
    }

    /** "GAP 업무 TYPE count" per gap count, sorted. */
    private List<String> gaps(JsonNode v) {
        List<String> out = new ArrayList<>();
        v.path("gaps").forEach(g -> out.add(g.path("gap").asString() + " " + bizName(g.path("bizId")) + " " + g.path("type").asString() + " "
                + g.path("count").asInt()));
        return out.stream().sorted().toList();
    }

    private List<Long> idsOf(String... keys) {
        return java.util.Arrays.stream(keys).map(ids::get).toList();
    }

    // ---- 현황

    @Test
    void theStatusCountsEachRequirementByStatus_andEachGapListItemBy업무AndType() {
        JsonNode v = get(admin, "/api/projects/" + p + "/status");
        assertThat(v.path("biz").findValuesAsString("name")).containsExactly("현황 가", "현황 나");
        assertThat(keys(v.path("gapLabels"))).containsExactly(
                "BIZ_WITHOUT_BA", "BA_WITHOUT_DELIVERABLE", "IT_WITHOUT_DELIVERABLE", "NEW_WITHOUT_REQ", "UNTESTED", "UNDOCUMENTED", "IMPACT");
        assertThat(v.path("gapLabels").path("UNDOCUMENTED").asString()).isEqualTo("필수 칸 빈 항목");
        assertThat(v.path("gapRules").path("NEW_WITHOUT_REQ").asString()).isEqualTo(
                "어느 요구사항에도 이어지지 않은 신규 산출물입니다. 하위 항목은 상위 항목이 이어져 있으면 빠집니다. 해당 없음으로 정한 항목도 빠집니다. 상위 항목의 해당 없음은 하위 항목을 빼지 않습니다.");
        assertThat(statuses(v)).containsExactly(
                "SA BA_REQ 보완요청 1", "SA BA_REQ 작성중 1", "SA BA_REQ 확인완료 1", "SA BA_REQ 확인요청 1",
                "SA BIZ_REQ 반려 1", "SA BIZ_REQ 분석중 1", "SA BIZ_REQ 작성중 1", "SB BIZ_REQ 제출 1");
        assertThat(gaps(v)).containsExactly(
                "BA_WITHOUT_DELIVERABLE SA BA_REQ 3",
                "BIZ_WITHOUT_BA SA BIZ_REQ 2",
                "BIZ_WITHOUT_BA SB BIZ_REQ 1",
                "IMPACT SA PROGRAM 1",
                "NEW_WITHOUT_REQ SA TABLE 1",
                "UNDOCUMENTED SA BA_REQ 3",
                "UNDOCUMENTED SA BIZ_REQ 2",
                "UNDOCUMENTED SA PROGRAM 1",
                "UNDOCUMENTED SA SCREEN 2",
                "UNDOCUMENTED SB BIZ_REQ 1",
                "UNDOCUMENTED SB PROGRAM 1",
                "UNTESTED SA SCREEN 1",
                "UNTESTED SA TABLE 1");
    }

    /** "업무 TYPE items undocumented 신규 변경 현행" per 산출물 type of an 업무, sorted. */
    private List<String> documents(JsonNode v) {
        List<String> out = new ArrayList<>();
        v.path("documents").forEach(d -> out.add(bizName(d.path("bizId")) + " " + d.path("type").asString() + " " + d.path("items").asInt() + " "
                + d.path("undocumented").asInt() + " " + d.path("added").asInt() + " " + d.path("changed").asInt() + " " + d.path("kept").asInt()));
        return out.stream().sorted().toList();
    }

    @Test
    void theStatusCountsEach산출물TypeOfEach업무_whatIsUndocumented_andIts구분() {
        assertThat(documents(get(admin, "/api/projects/" + p + "/status"))).as("requirements are not 산출물").containsExactly(
                "SA PROGRAM 1 1 0 0 1",
                "SA SCREEN 3 2 0 1 2",
                "SA TABLE 1 0 1 0 0",
                "SB PROGRAM 1 1 0 0 1");
        assertThat(documents(get(admin, "/api/projects/" + p + "/status?biz=" + sb))).containsExactly("SB PROGRAM 1 1 0 0 1");
        assertThat(documents(get(admin, "/api/projects/" + p + "/status?system=" + system))).containsExactly("SA SCREEN 1 1 0 0 1");
    }

    @Test
    void theStatusSaysWhichRequiredFieldsCount_andWhich업무HideOrAddSome() {
        templates.setHidden(admin, p, ItemType.SCREEN, sb, Set.of("content"));
        templates.addBizField(admin, p, ItemType.SCREEN, sa, "검토자", FieldType.TEXT, Map.of(), true);
        JsonNode rules = get(admin, "/api/projects/" + p + "/status").path("rules");
        JsonNode screen = rule(rules, "SCREEN");
        assertThat(screen.path("fields").valueStream().map(JsonNode::asString).toList()).containsExactly("화면유형", "화면 내용");
        assertThat(screen.path("document").asBoolean()).isFalse();
        List<String> biz = new ArrayList<>();
        screen.path("biz").forEach(b -> biz.add(bizName(b.path("bizId")) + " hides " + b.path("hidden").valueStream().map(JsonNode::asString).toList()
                + " adds " + b.path("added").valueStream().map(JsonNode::asString).toList()));
        assertThat(biz).containsExactlyInAnyOrder("SA hides [] adds [검토자]", "SB hides [화면 내용] adds []");
        assertThat(rule(rules, "PROCESS").path("document").asBoolean()).as("an empty document is 미완료").isTrue();
        assertThat(rule(rules, "TABLE").path("fields")).as("no required field").isEmpty();
        assertThat(rule(rules, "PROGRAM").path("biz")).isEmpty();
    }

    @Test
    void thePagePrintsTheServersSentences_theRulesInWordsOnce() {
        templates.setHidden(admin, p, ItemType.SCREEN, sb, Set.of("content"));
        JsonNode said = get(admin, "/api/projects/" + p + "/status").path("sentences");
        assertThat(said.path("confirm").asString()).isEqualTo(StatusRules.CONFIRM);
        assertThat(said.path("done").asString()).isEqualTo(StatusRules.DONE);
        assertThat(said.path("origin").asString()).isEqualTo(StatusRules.ORIGIN);
        assertThat(said.path("notApplicable").asString()).isEqualTo(StatusRules.NOT_APPLICABLE);
        assertThat(said.path("review").asString()).startsWith("검토율 = ");
        assertThat(said.path("required").path("SCREEN").asString()).isEqualTo("필수 칸(화면유형, 화면 내용) 중 하나라도 빈 항목이 미완료입니다.");
        assertThat(said.path("required").path("TABLE").asString()).isEqualTo("필수 칸이 없어 모두 완료로 셉니다.");
        assertThat(said.path("biz").path("SCREEN").path(String.valueOf(sb)).asString()).isEqualTo("현황 나에서는 화면 내용 칸을 쓰지 않아 세지 않습니다.");
        assertThat(said.path("biz").has("PROGRAM")).isFalse();
    }

    private static JsonNode rule(JsonNode rules, String type) {
        for (JsonNode r : rules) if (r.path("type").asString().equals(type)) return r;
        throw new AssertionError("no rule for " + type + " in " + rules);
    }

    @Test
    void the업무AndSystemFiltersNarrowEveryCount_andAnUnknownOneIsRefused() {
        JsonNode onlyB = get(admin, "/api/projects/" + p + "/status?biz=" + sb);
        assertThat(onlyB.path("biz").findValuesAsString("name")).containsExactly("현황 나");
        assertThat(statuses(onlyB)).containsExactly("SB BIZ_REQ 제출 1");
        assertThat(gaps(onlyB)).containsExactly("BIZ_WITHOUT_BA SB BIZ_REQ 1", "UNDOCUMENTED SB BIZ_REQ 1", "UNDOCUMENTED SB PROGRAM 1");
        JsonNode both = get(admin, "/api/projects/" + p + "/status?biz=" + sb + "&biz=" + sa);
        assertThat(both.path("biz").findValuesAsString("name")).as("in the menu's order").containsExactly("현황 가", "현황 나");

        JsonNode inSystem = get(admin, "/api/projects/" + p + "/status?system=" + system);
        assertThat(statuses(inSystem)).isEmpty();
        assertThat(gaps(inSystem)).containsExactly("UNDOCUMENTED SA SCREEN 1");

        long other = projects.createBiz(projects.createProject("S" + UUID.randomUUID().toString().substring(0, 8), "다른", null), "SX", "다른").id();
        assertThat(session(admin).get("/api/projects/" + p + "/status?biz=" + other).status()).isEqualTo(400);
        assertThat(session(admin).get("/api/projects/" + p + "/status?weeks=0").status()).isEqualTo(400);
    }

    @Test
    void theTrendCountsCreatedSubmittedAndConfirmedPerWeek_thisWeekLast() {
        JsonNode v = get(admin, "/api/projects/" + p + "/status?weeks=2");
        List<String> weeks = new ArrayList<>();
        v.path("trend").forEach(w -> weeks.add(w.path("monday").asString() + " " + w.path("created").asInt() + " " + w.path("submitted").asInt()
                + " " + w.path("confirmed").asInt()));
        assertThat(weeks).containsExactly(monday.minusWeeks(1) + " 0 0 0", monday + " 8 3 1");

        JsonNode onlyB = get(admin, "/api/projects/" + p + "/status?weeks=1&biz=" + sb);
        assertThat(onlyB.path("trend").get(0).path("created").asInt()).isEqualTo(1);
        assertThat(onlyB.path("trend").get(0).path("submitted").asInt()).isEqualTo(1);
        assertThat(onlyB.path("trend").get(0).path("confirmed").asInt()).isZero();
    }

    @Test
    void aViewerReadsTheSameCounts_andTheListsTheyOpen() {
        JsonNode mine = get(admin, "/api/projects/" + p + "/status");
        JsonNode theirs = get(viewer, "/api/projects/" + p + "/status");
        assertThat(statuses(theirs)).isEqualTo(statuses(mine));
        assertThat(gaps(theirs)).isEqualTo(gaps(mine));

        JsonNode undocumented = get(viewer, "/api/projects/" + p + "/status/gaps/UNDOCUMENTED?type=SCREEN");
        assertThat(undocumented.path("ids").valueStream().map(JsonNode::asLong).toList()).containsExactlyInAnyOrderElementsOf(idsOf("screen2", "screen3"));
        TestResponse list = session(viewer).get("/api/projects/" + p + "/items?type=SCREEN");
        assertThat(list.status()).isEqualTo(200);
        assertThat(list.json().path("items").findValuesAsString("code")).hasSize(3);
        assertThat(session(viewer).get("/api/projects/" + p + "/status/weekly?week=" + monday).status()).isEqualTo(200);
    }

    // ---- the record

    /** The project's nightly records: "day numbers-json", oldest first. */
    private List<String> nights() {
        return jdbc.sql("select day, numbers::text from status_record where project_id = ? and baseline_id is null order by day").param(p)
                .query((rs, n) -> rs.getObject(1, LocalDate.class) + " " + rs.getString(2)).list();
    }

    /** The 현황's numbers as the page reads them, in the record's JSON shape. */
    private JsonNode numbersNow() {
        JsonNode v = get(admin, "/api/projects/" + p + "/status");
        var out = jsonMapper.createObjectNode();
        for (String k : List.of("statuses", "gaps", "notApplicable", "documents", "reviews")) out.set(k, v.path(k));
        return out;
    }

    @Test
    void theNightKeepsEvery업무sNumbersOnceADay_andTheStatusSaysWhenTheRecordBegan() {
        LocalDate today = LocalDate.ofInstant(clock.instant(), SEOUL);
        assertThat(get(admin, "/api/projects/" + p + "/status").path("recordedSince").isNull()).isTrue();
        JsonNode before = numbersNow();

        recorder.recordDue();
        assertThat(nights()).hasSize(1);
        assertThat(nights().getFirst()).startsWith(today + " ");
        assertThat(jsonMapper.readTree(nights().getFirst().substring(11))).as("what the 현황 showed").isEqualTo(before);
        assertThat(documents(jsonMapper.readTree(nights().getFirst().substring(11)))).contains("SA SCREEN 3 2 0 1 2");

        String kept = nights().getFirst();
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(new FieldEdit(ids.get("screen2"), "fields.content", "채운 화면 내용"),
                new FieldEdit(ids.get("screen2"), "fields.screen_type", "조회")), List.of(), List.of(), List.of())).rejected()).isEmpty();
        recorder.recordDue();
        assertThat(nights()).as("one record a day, the first one kept").containsExactly(kept);

        clock.advance(Duration.ofDays(1));
        recorder.recordDue();
        assertThat(nights()).hasSize(2);
        assertThat(documents(jsonMapper.readTree(nights().getLast().substring(11)))).contains("SA SCREEN 3 1 0 1 2");
        assertThat(get(admin, "/api/projects/" + p + "/status").path("recordedSince").asString()).isEqualTo(today.toString());
    }

    @Test
    void a기준선KeepsTheNumbersOfItsMoment() {
        JsonNode before = numbersNow();
        TestResponse r = session(admin).post("/api/projects/" + p + "/baselines", Map.of("name", "현행 확정 " + UUID.randomUUID()));
        assertThat(r.status()).isEqualTo(200);
        long baseline = r.json().path("id").asLong();
        String kept = jdbc.sql("select numbers::text from status_record where baseline_id = ?").param(baseline).query(String.class).single();
        assertThat(jsonMapper.readTree(kept)).isEqualTo(before);
        assertThat(nights()).as("a 기준선's record is not the night's").isEmpty();

        assertThat(session(admin).delete("/api/projects/" + p + "/baselines/" + baseline, null).status()).isEqualTo(204);
        assertThat(jdbc.sql("select count(*) from status_record where baseline_id = ?").param(baseline).query(Long.class).single()).isZero();
    }

    // ---- 비교 기준

    private void fillScreen2() {
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(new FieldEdit(ids.get("screen2"), "fields.content", "채운 화면 내용"),
                new FieldEdit(ids.get("screen2"), "fields.screen_type", "조회")), List.of(), List.of(), List.of())).rejected()).isEmpty();
    }

    /**
     * Nights kept on the first day, the next and the sixth: screen2 is filled after the first, so 현황 가's 화면 미완료 goes
     * 2 → 1. A week after the first night, 지난주 is that night's record; a chosen day is its own night's, never a nearer one.
     */
    @Test
    void theStatusBesideAKeptNight_lastWeekOrAChosenDay_saysEachNumberThen_andNoRecordIsNotZero() {
        LocalDate first = LocalDate.ofInstant(clock.instant(), SEOUL);
        recorder.recordDue();
        fillScreen2();
        clock.advance(Duration.ofDays(1));
        recorder.recordDue();
        clock.advance(Duration.ofDays(5));
        recorder.recordDue();
        clock.advance(Duration.ofDays(1));
        assertThat(nights()).hasSize(3);

        JsonNode lastWeek = get(admin, "/api/projects/" + p + "/status?compare=week");
        assertThat(documents(lastWeek)).as("now").contains("SA SCREEN 3 1 0 1 2");
        JsonNode then = lastWeek.path("then");
        assertThat(then.path("label").asString()).isEqualTo("지난주");
        assertThat(then.path("day").asString()).isEqualTo(first.toString());
        assertThat(then.path("takenAt").isNull()).isFalse();
        assertThat(then.path("biz").isNull()).as("a night keeps every 업무").isTrue();
        assertThat(documents(then.path("numbers"))).as("the first night").contains("SA SCREEN 3 2 0 1 2");
        assertThat(statuses(then.path("numbers"))).isEqualTo(statuses(lastWeek));

        JsonNode chosen = get(admin, "/api/projects/" + p + "/status?compare=" + first.plusDays(1)).path("then");
        assertThat(chosen.path("label").asString()).isEqualTo(first.plusDays(1).toString());
        assertThat(documents(chosen.path("numbers"))).contains("SA SCREEN 3 1 0 1 2");

        JsonNode none = get(admin, "/api/projects/" + p + "/status?compare=" + first.plusDays(2)).path("then");
        assertThat(none.path("day").asString()).isEqualTo(first.plusDays(2).toString());
        assertThat(none.path("takenAt").isNull()).isTrue();
        assertThat(none.path("numbers").isNull()).as("no record that day: 기록 없음, not a record of zeros").isTrue();
        assertThat(none.path("missing").asString()).isEqualTo("그날의 기록이 없습니다.");

        JsonNode onlyB = get(admin, "/api/projects/" + p + "/status?biz=" + sb + "&compare=week").path("then").path("numbers");
        assertThat(documents(onlyB)).containsExactly("SB PROGRAM 1 1 0 0 1");
        assertThat(statuses(onlyB)).containsExactly("SB BIZ_REQ 제출 1");

        JsonNode bySystem = get(admin, "/api/projects/" + p + "/status?system=" + system + "&compare=week").path("then");
        assertThat(bySystem.path("numbers").isNull()).as("the record is kept per 업무, not per 현행 시스템").isTrue();
        assertThat(bySystem.path("missing").asString()).isEqualTo("기록은 업무별로만 남아 현행 시스템을 고르면 비교할 수 없습니다.");

        assertThat(get(admin, "/api/projects/" + p + "/status").path("then").isNull()).as("no compare asked").isTrue();
        assertThat(session(admin).get("/api/projects/" + p + "/status?compare=yesterday").status()).isEqualTo(400);
        assertThat(session(admin).get("/api/projects/" + p + "/status?compare=" + first.plusDays(30)).status()).as("a day to come").isEqualTo(400);
    }

    /** Each count and rate becomes 지금, the point's own and 증감; a point with no record says 기록 없음 there, never 0. */
    @Test
    void the현황WorkbookBesideAPointHas지금그때And증감ForEveryNumber() throws IOException {
        LocalDate first = LocalDate.ofInstant(clock.instant(), SEOUL);
        recorder.recordDue();
        fillScreen2();
        clock.advance(Duration.ofDays(7));

        TestResponse r = session(viewer).get("/api/projects/" + p + "/status/export?compare=week");
        assertThat(r.status()).isEqualTo(200);
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(r.body()))) {
            List<List<Row>> sheets = new ArrayList<>();
            for (Sheet sheet : wb.getSheets().toList()) sheets.add(sheet.read());
            assertThat(cells(sheets.get(0).get(0)).get(0)).contains(" 기준 · 비교 기준 지난주 (" + first + " 기록)");

            List<Row> baReq = sheets.get(1);
            assertThat(cells(baReq.get(1)).subList(0, 4)).containsExactly("업무", "작성중", "", "");
            assertThat(cells(baReq.get(2)).subList(1, 4)).containsExactly("지금", "지난주", "증감");
            assertThat(cells(baReq.get(3)).subList(0, 4)).containsExactly("현황 가", "1", "1", "0");
            assertThat(rate(baReq.get(3), 16)).isCloseTo(1 / 3.0, within(1e-9));
            assertThat(rate(baReq.get(3), 17)).isCloseTo(1 / 3.0, within(1e-9));
            assertThat(rate(baReq.get(3), 18)).as("증감 of a rate").isCloseTo(0, within(1e-9));

            List<Row> doc = sheets.get(3);
            assertThat(cells(doc.get(1)).get(1)).isEqualTo("화면");
            assertThat(cells(doc.get(1)).get(19)).isEqualTo("프로그램");
            assertThat(cells(doc.get(2)).get(4)).isEqualTo("미완료");
            assertThat(cells(doc.get(3)).subList(1, 10)).containsExactly("지금", "지난주", "증감", "지금", "지난주", "증감", "지금", "지난주", "증감");
            List<String> inA = cells(doc.get(4));
            assertThat(inA.subList(0, 7)).containsExactly("현황 가", "3", "3", "0", "1", "2", "-1");
            assertThat(doc.get(4).getCell(6).getType()).as("증감 is a number").isEqualTo(CellType.NUMBER);
            assertThat(rate(doc.get(4), 7)).isCloseTo(2 / 3.0, within(1e-9));
            assertThat(rate(doc.get(4), 8)).isCloseTo(1 / 3.0, within(1e-9));
            assertThat(rate(doc.get(4), 9)).isCloseTo(1 / 3.0, within(1e-9));

            List<Row> trend = sheets.get(5);
            assertThat(cells(trend.get(1))).as("the trend is history, not a record: no 비교").containsExactly("주 (월요일)", "생성", "제출", "확인완료");
        }

        TestResponse none = session(viewer).get("/api/projects/" + p + "/status/export?compare=" + first.plusDays(2));
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(none.body()))) {
            List<Row> doc = wb.getSheets().skip(3).findFirst().orElseThrow().read();
            assertThat(cells(doc.get(3)).get(2)).isEqualTo(first.plusDays(2).toString());
            List<String> inA = cells(doc.get(4));
            assertThat(inA.subList(0, 4)).containsExactly("현황 가", "3", "기록 없음", "");
            assertThat(doc.stream().map(row -> cells(row).get(0))).contains("비교 기준: 그날의 기록이 없습니다.");
        }
    }

    @Test
    void theStatusBesideA기준선IsTheRecordItTookWithIt() {
        TestResponse r = session(admin).post("/api/projects/" + p + "/baselines", Map.of("name", "현행 확정 " + UUID.randomUUID()));
        assertThat(r.status()).isEqualTo(200);
        long baseline = r.json().path("id").asLong();
        String name = r.json().path("name").asString();
        fillScreen2();

        JsonNode v = get(viewer, "/api/projects/" + p + "/status?compare=baseline-" + baseline);
        JsonNode then = v.path("then");
        assertThat(then.path("label").asString()).isEqualTo(name);
        assertThat(then.path("baselineId").asLong()).isEqualTo(baseline);
        assertThat(documents(then.path("numbers"))).contains("SA SCREEN 3 2 0 1 2");
        assertThat(documents(v)).contains("SA SCREEN 3 1 0 1 2");

        long other = projects.createProject("S" + UUID.randomUUID().toString().substring(0, 8), "다른", null);
        TestResponse elsewhere = session(admin).post("/api/projects/" + other + "/baselines", Map.of("name", "다른 기준선"));
        assertThat(session(admin).get("/api/projects/" + p + "/status?compare=baseline-" + elsewhere.json().path("id").asLong()).status())
                .as("another project's 기준선").isEqualTo(404);
    }

    /** "GAP 업무 count" per 해당 없음 count, sorted. */
    private List<String> notApplicable(JsonNode v) {
        List<String> out = new ArrayList<>();
        v.path("notApplicable").forEach(n -> out.add(n.path("gap").asString() + " " + bizName(n.path("bizId")) + " " + n.path("count").asInt()));
        return out.stream().sorted().toList();
    }

    @Test
    void itRequirementsCountBy업무AndStatus_inTheirOwnGapList_andTheNightKeepsThem() throws IOException {
        create(ba, "it1", ItemType.IT_REQ, "SA", Map.of("fields.category", "성능", "fields.content", "2초 안에 첫 화면"));
        create(ba, "it2", ItemType.IT_REQ, "SA", Map.of("fields.category", "보안", "fields.content", "비밀번호 암호화", "status", "확정"));
        create(ba, "it3", ItemType.IT_REQ, "SB", Map.of());
        links.add(admin, LinkType.REQ_ITEM, ids.get("it1"), ids.get("program2"), Map.of());
        assertThat(gapActions.setAside(ba, p, List.of(ids.get("it2")), "인프라 구성으로 충족").changed()).isEqualTo(1);

        JsonNode v = get(admin, "/api/projects/" + p + "/status");
        assertThat(statuses(v)).contains("SA IT_REQ 작성중 1", "SA IT_REQ 확정 1", "SB IT_REQ 작성중 1");
        assertThat(gaps(v)).contains("IT_WITHOUT_DELIVERABLE SB IT_REQ 1", "UNDOCUMENTED SB IT_REQ 1")
                .noneMatch(g -> g.startsWith("IT_WITHOUT_DELIVERABLE SA"));
        assertThat(notApplicable(v)).containsExactly("IT_WITHOUT_DELIVERABLE SA 1");
        assertThat(v.path("gapLabels").path("IT_WITHOUT_DELIVERABLE").asString()).isEqualTo("산출물 없는 IT 요건");

        recorder.recordDue();
        JsonNode night = jsonMapper.readTree(nights().getFirst().substring(11));
        assertThat(night).isEqualTo(numbersNow());
        assertThat(statuses(night)).contains("SA IT_REQ 확정 1");

        TestResponse r = session(viewer).get("/api/projects/" + p + "/status/export");
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(r.body()))) {
            assertThat(wb.getSheets().map(Sheet::getName).toList()).startsWith("현업 요구사항", "BA 요구사항", "IT 요건", "문서화");
            List<Row> it = wb.getSheets().skip(2).findFirst().orElseThrow().read();
            assertThat(cells(it.get(1))).containsExactly("업무", "작성중", "검토중", "확정", "합계");
            assertThat(cells(it.get(2))).containsExactly("현황 가", "1", "0", "1", "2");
            assertThat(cells(it.get(3))).containsExactly("현황 나", "1", "0", "0", "1");
        }
    }

    @Test
    void theNightAndA기준선KeepEach업무s해당없음BesideIts누락() {
        assertThat(gapActions.setAside(ba, p, List.of(ids.get("t1")), "기술 테이블").changed()).isEqualTo(1);
        JsonNode now = numbersNow();
        assertThat(notApplicable(now)).containsExactly("NEW_WITHOUT_REQ SA 1");

        recorder.recordDue();
        JsonNode night = jsonMapper.readTree(nights().getFirst().substring(11));
        assertThat(night).as("what the 현황 showed").isEqualTo(now);
        assertThat(notApplicable(night)).containsExactly("NEW_WITHOUT_REQ SA 1");
        assertThat(gaps(night)).as("t1 left 요구사항 없는 신규 항목").noneMatch(g -> g.startsWith("NEW_WITHOUT_REQ "));

        TestResponse r = session(admin).post("/api/projects/" + p + "/baselines", Map.of("name", "해당 없음 " + UUID.randomUUID()));
        assertThat(r.status()).isEqualTo(200);
        String kept = jdbc.sql("select numbers::text from status_record where baseline_id = ?").param(r.json().path("id").asLong())
                .query(String.class).single();
        assertThat(notApplicable(jsonMapper.readTree(kept))).containsExactly("NEW_WITHOUT_REQ SA 1");
    }

    // ---- 주간 보고

    /** "KIND 업무 count" per count, sorted. */
    private List<String> counts(JsonNode r) {
        List<String> out = new ArrayList<>();
        r.path("counts").forEach(c -> out.add(c.path("kind").asString() + " " + bizName(c.path("bizId")) + " " + c.path("count").asInt()));
        return out.stream().sorted().toList();
    }

    private Map<String, Integer> totals(JsonNode r) {
        Map<String, Integer> out = new TreeMap<>();
        r.path("totals").properties().forEach(e -> out.put(e.getKey(), e.getValue().asInt()));
        return out;
    }

    @Test
    void theWeeklyReportCountsWhatChangedThatWeekPer업무_aLinkAcross업무InEach_andTheTotalsOnce() {
        JsonNode r = get(admin, "/api/projects/" + p + "/status/weekly?week=" + monday.plusDays(4));
        assertThat(r.path("week").asString()).isEqualTo(monday.toString());
        assertThat(keys(r.path("kinds"))).containsExactly(Arrays.stream(Kind.values()).map(Kind::name).toArray(String[]::new));
        assertThat(r.path("kinds").path("LINKED").asString()).isEqualTo("연결 추가");
        assertThat(Instant.parse(r.path("from").asString())).isEqualTo(monday.atStartOfDay(SEOUL).toInstant());
        assertThat(counts(r)).containsExactly(
                "CONFIRMED SA 1", "CREATED_BA SA 4", "CREATED_BIZ SA 3", "CREATED_BIZ SB 1", "IMPACT_CLEARED SB 1", "IMPACT_RAISED SA 1",
                "IMPACT_RAISED SB 1", "LINKED SA 6", "LINKED SB 1", "REJECTED SA 1", "REVISION SA 1", "SUBMITTED SA 2", "SUBMITTED SB 1");
        assertThat(totals(r)).containsExactlyEntriesOf(new TreeMap<>(Map.of("CREATED_BIZ", 4, "CREATED_BA", 4, "SUBMITTED", 3, "REJECTED", 1,
                "CONFIRMED", 1, "REVISION", 1, "LINKED", 6, "IMPACT_RAISED", 2, "IMPACT_CLEARED", 1)));
        assertThat(r.path("unrecorded")).isEmpty();

        List<String> rejected = new ArrayList<>();
        r.path("changes").forEach(c -> {
            if (c.path("kind").asString().equals("REJECTED")) rejected.add(c.path("item").path("id").asLong() + " " + c.path("by").path("id").asLong());
        });
        assertThat(rejected).containsExactly(ids.get("h3") + " " + ba.id());

        assertThat(r.path("confirmWaiting").findValuesAsString("code")).hasSize(1);
        assertThat(r.path("confirmWaiting").get(0).path("item").path("id").asLong()).isEqualTo(ids.get("b2"));
        assertThat(r.path("confirmWaiting").get(0).path("note").asString()).isEqualTo("확인 대기: " + biz.displayName());
        assertThat(r.path("impactWaiting").get(0).path("item").path("id").asLong()).as("program1 was cleared").isEqualTo(ids.get("program2"));
        assertThat(r.path("impactWaiting")).hasSize(1);

        JsonNode onlyB = get(admin, "/api/projects/" + p + "/status/weekly?week=" + monday + "&biz=" + sb);
        assertThat(counts(onlyB)).containsExactly("CREATED_BIZ SB 1", "IMPACT_CLEARED SB 1", "IMPACT_RAISED SB 1", "LINKED SB 1", "SUBMITTED SB 1");
        assertThat(onlyB.path("confirmWaiting")).isEmpty();
        assertThat(onlyB.path("impactWaiting")).isEmpty();
        assertThat(counts(get(admin, "/api/projects/" + p + "/status/weekly?week=" + monday.minusWeeks(1)))).isEmpty();
    }

    @Test
    void theWeeklyWaitingListsSayHowManyAreOpenBesideTheOldestTenTheyShow() {
        for (int i = 0; i < 11; i++) {
            String key = "w" + i;
            create(ba, key, ItemType.BA_REQ, "SA", Map.of("fields.content", "대기 " + i));
            links.add(admin, LinkType.REFINES, ids.get("h2"), ids.get(key), Map.of());
            drain();
            act(ba, key, Action.REQUEST_CONFIRM, null);
        }
        JsonNode r = get(admin, "/api/projects/" + p + "/status/weekly?week=" + monday);
        assertThat(r.path("confirmWaiting")).hasSize(StatusService.WAITING_SHOWN);
        assertThat(r.path("confirmWaiting").get(0).path("item").path("id").asLong()).as("the oldest first").isEqualTo(ids.get("b2"));
        assertThat(r.path("confirmWaitingCount").asInt()).isEqualTo(12);
        assertThat(r.path("impactWaitingCount").asInt()).isEqualTo(1);
        JsonNode onlyB = get(admin, "/api/projects/" + p + "/status/weekly?week=" + monday + "&biz=" + sb);
        assertThat(onlyB.path("confirmWaitingCount").asInt()).isZero();
    }

    @Test
    void aChangeAtSunday2359CountsInItsWeek_andOneAtMonday0000InTheNext_inSeoulTime() {
        LocalDate sunday = monday.minusWeeks(3).plusDays(6);
        clock.set(LocalDateTime.of(sunday, java.time.LocalTime.of(23, 59)).atZone(SEOUL).toInstant().minusSeconds(1));
        long late = create(biz, "late", ItemType.BIZ_REQ, "SA", Map.of());
        clock.set(sunday.plusDays(1).atStartOfDay(SEOUL).toInstant().minusSeconds(1));
        long early = create(biz, "early", ItemType.BIZ_REQ, "SA", Map.of());

        JsonNode thatWeek = get(admin, "/api/projects/" + p + "/status/weekly?week=" + sunday);
        JsonNode next = get(admin, "/api/projects/" + p + "/status/weekly?week=" + sunday.plusDays(1));
        assertThat(changed(thatWeek)).containsExactly(late);
        assertThat(changed(next)).containsExactly(early);
        assertThat(Instant.parse(thatWeek.path("to").asString())).isEqualTo(Instant.parse(next.path("from").asString()));
        assertThat(LocalDateTime.ofInstant(Instant.parse(next.path("from").asString()), SEOUL)).isEqualTo(sunday.plusDays(1).atStartOfDay());
    }

    private static List<Long> changed(JsonNode r) {
        List<Long> out = new ArrayList<>();
        r.path("changes").forEach(c -> out.add(c.path("item").path("id").asLong()));
        return out;
    }

    @Test
    void onlyTheWeekTheRaiseRecordBeganInSaysSo_andTheDefaultIsTheLastFullWeek() {
        LocalDate start = LocalDate.ofInstant(jdbc.sql("select since from recorded_since where what = 'impact_raise'")
                .query(java.time.OffsetDateTime.class).single().toInstant(), SEOUL);
        JsonNode began = get(admin, "/api/projects/" + p + "/status/weekly?week=" + start);
        assertThat(began.path("unrecorded").findValuesAsString("kind")).containsExactly("IMPACT_RAISED");
        JsonNode r = get(admin, "/api/projects/" + p + "/status/weekly?week=" + start.minusWeeks(2));
        assertThat(r.path("unrecorded")).isEmpty();

        JsonNode byDefault = get(admin, "/api/projects/" + p + "/status/weekly");
        assertThat(byDefault.path("week").asString()).isEqualTo(monday.minusWeeks(1).toString());
    }

    // ---- 엑셀

    @Test
    void theWorkbookHasASummaryWithTotals_aSheetPer업무_andTheWaitingLists() throws IOException {
        TestResponse r = session(viewer).get("/api/projects/" + p + "/status/weekly/export?week=" + monday);
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.header("Content-Disposition")).contains(".xlsx");
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(r.body()))) {
            assertThat(wb.getSheets().map(Sheet::getName).toList()).containsExactly("요약", "현황 가", "현황 나", "확인요청 대기", "영향확인 대기");
            List<Row> summary = wb.getSheets().findFirst().orElseThrow().read();
            List<String> head = cells(summary.get(1));
            assertThat(head).containsExactly("업무", "새 현업 요구사항", "새 BA 요구사항", "제출", "반려", "확인완료", "보완요청", "연결 추가", "영향확인 발생",
                    "영향확인 확인");
            assertThat(cells(summary.get(2))).containsExactly("현황 가", "3", "4", "2", "1", "1", "1", "6", "1", "0");
            assertThat(cells(summary.get(3))).containsExactly("현황 나", "1", "0", "1", "0", "0", "0", "1", "1", "1");
            assertThat(cells(summary.get(4))).containsExactly("합계", "4", "4", "3", "1", "1", "1", "6", "2", "1");

            List<Row> inA = wb.getSheets().skip(1).findFirst().orElseThrow().read();
            assertThat(inA).as("연결 추가 is counted in 요약, not listed: a line under the rows says how many").hasSize(2 + 3 + 4 + 2 + 1 + 1 + 1 + 1 + 1);
            assertThat(inA.stream().map(row -> cells(row).get(0))).doesNotContain("연결 추가");
            assertThat(cells(inA.getLast()).get(0)).isEqualTo("연결 추가 6건은 하나씩 적지 않습니다. 수는 요약에 있습니다.");

            // Under the week's counts, the 현황's tables as they are now.
            List<String> firsts = summary.stream().map(row -> cells(row).get(0)).toList();
            assertThat(firsts).contains("업무 시트에는 연결 추가를 하나씩 적지 않습니다. 수는 이 표에 있습니다.");
            assertThat(firsts).anyMatch(f -> f.startsWith("현황 · ") && f.endsWith("기준 (내려받은 시각의 숫자입니다)"));
            int ba = firsts.indexOf("BA 요구사항");
            assertThat(cells(summary.get(ba + 1))).containsExactly("업무", "작성중", "확인요청", "확인완료", "보완요청", "합계", "확인율");
            assertThat(cells(summary.get(ba + 2)).subList(0, 6)).containsExactly("현황 가", "1", "1", "1", "1", "4");
            assertThat(firsts).contains("문서화", "누락 점검", "주별 추이", StatusRules.CONFIRM);
            List<Row> waiting = wb.getSheets().skip(3).findFirst().orElseThrow().read();
            assertThat(cells(waiting.get(2)).get(0)).isEqualTo(jdbc.sql("select code from item where id = ?").param(ids.get("b2")).query(String.class).single());
        }
    }

    /** K4: an 업무 whose week was only linking gets its sheet, which says how many links it gained and where they are counted. */
    @Test
    void an업무WhoseWeekWasOnlyLinksHasItsSheetSayingHowMany() throws IOException {
        long sc = projects.createBiz(p, "SC", "현황 다").id();
        Instant now = clock.instant();
        clock.set(monday.minusDays(3).atTime(10, 0).atZone(SEOUL).toInstant());
        create(admin, "c1", ItemType.SCREEN, "SC", Map.of());
        clock.set(now);
        links.add(admin, LinkType.REQ_ITEM, ids.get("b2"), ids.get("c1"), Map.of());
        drain();
        assertThat(sc).isPositive();

        TestResponse r = session(viewer).get("/api/projects/" + p + "/status/weekly/export?week=" + monday);
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(r.body()))) {
            assertThat(wb.getSheets().map(Sheet::getName).toList()).containsExactly("요약", "현황 가", "현황 나", "현황 다", "확인요청 대기", "영향확인 대기");
            List<Row> inC = wb.getSheets().skip(3).findFirst().orElseThrow().read();
            assertThat(inC.stream().map(row -> cells(row).get(0)).toList()).as("its line, the columns, and how many links").satisfiesExactly(
                    line -> assertThat(line).startsWith("현황 다 · 주간 보고 · " + monday + " ~ "), head -> assertThat(head).isEqualTo("구분"),
                    note -> assertThat(note).isEqualTo("연결 추가 1건은 하나씩 적지 않습니다. 수는 요약에 있습니다."));
            List<Row> inA = wb.getSheets().skip(1).findFirst().orElseThrow().read();
            assertThat(cells(inA.getLast()).get(0)).isEqualTo("연결 추가 7건은 하나씩 적지 않습니다. 수는 요약에 있습니다.");
        }
    }

    @Test
    void the현황WorkbookHasASheetPerTable_numbersOnly_andSaysWhatItCountedAndHow() throws IOException {
        TestResponse r = session(viewer).get("/api/projects/" + p + "/status/export");
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.header("Content-Disposition")).contains("_" + LocalDate.ofInstant(clock.instant(), SEOUL).toString().replace("-", "") + ".xlsx");
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(r.body()))) {
            assertThat(wb.getSheets().map(Sheet::getName).toList()).containsExactly("현업 요구사항", "BA 요구사항", "IT 요건", "문서화", "누락 점검", "주별 추이");
            List<List<Row>> sheets = new ArrayList<>();
            for (Sheet sheet : wb.getSheets().toList()) sheets.add(sheet.read());
            for (List<Row> sheet : sheets) assertThat(cells(sheet.get(0)).get(0)).startsWith("현황 · 업무 전체 · ").endsWith(" 기준");

            List<Row> bizReq = sheets.get(0);
            assertThat(cells(bizReq.get(1))).containsExactly("업무", "작성중", "제출", "분석중", "반영완료", "반려", "합계");
            assertThat(cells(bizReq.get(2))).containsExactly("현황 가", "1", "0", "1", "0", "1", "3");
            assertThat(cells(bizReq.get(3))).containsExactly("현황 나", "0", "1", "0", "0", "0", "1");
            assertThat(cells(bizReq.get(4))).containsExactly("합계", "1", "1", "1", "0", "1", "4");
            assertThat(bizReq.get(2).getCell(1).getType()).as("a count is a number").isEqualTo(CellType.NUMBER);

            List<Row> baReq = sheets.get(1);
            assertThat(cells(baReq.get(1))).containsExactly("업무", "작성중", "확인요청", "확인완료", "보완요청", "합계", "확인율");
            assertThat(cells(baReq.get(2)).subList(0, 6)).containsExactly("현황 가", "1", "1", "1", "1", "4");
            assertThat(rate(baReq.get(2), 6)).as("확인완료 1 of the 3 past 작성중").isCloseTo(1 / 3.0, within(1e-9));
            assertThat(cells(baReq.get(3))).as("현황 나 has none past 작성중: no 확인율").containsExactly("현황 나", "0", "0", "0", "0", "0");
            assertThat(baReq.stream().map(row -> cells(row).get(0))).contains(StatusRules.CONFIRM);

            assertThat(cells(sheets.get(2).get(1))).containsExactly("업무", "작성중", "검토중", "확정", "합계");
            assertThat(cells(sheets.get(2).get(2))).containsExactly("현황 가", "0", "0", "0", "0");

            List<Row> doc = sheets.get(3);
            assertThat(cells(doc.get(1)).get(1)).isEqualTo("화면");
            assertThat(cells(doc.get(1)).get(7)).isEqualTo("프로그램");
            assertThat(cells(doc.get(1)).get(13)).isEqualTo("테이블");
            assertThat(cells(doc.get(2)).subList(1, 7)).containsExactly("전체", "미완료", "완료율", "신규", "변경", "현행");
            List<String> inA = cells(doc.get(3));
            assertThat(inA.get(0)).isEqualTo("현황 가");
            assertThat(List.of(inA.get(1), inA.get(2), inA.get(4), inA.get(5), inA.get(6))).containsExactly("3", "2", "0", "1", "2");
            assertThat(rate(doc.get(3), 3)).isCloseTo(1 / 3.0, within(1e-9));
            assertThat(rate(doc.get(3), 15)).as("테이블 t1 has no required field").isCloseTo(1.0, within(1e-9));
            assertThat(cells(doc.get(4)).subList(7, 9)).as("현황 나's program1").containsExactly("1", "1");
            assertThat(doc.stream().map(row -> cells(row).get(0))).contains(StatusRules.DONE, "화면: 필수 칸(화면유형, 화면 내용) 중 하나라도 빈 항목이 미완료입니다.",
                    StatusRules.ORIGIN);

            List<Row> gaps = sheets.get(4);
            assertThat(cells(gaps.get(2))).containsExactly("", "현업 요구사항", "합계", "BA 요구사항", "합계", "합계", "해당 없음", "테이블", "합계", "해당 없음",
                    "화면", "테이블", "합계", "현업 요구사항", "BA 요구사항", "화면", "프로그램", "합계", "프로그램", "합계");
            assertThat(cells(gaps.get(3))).containsExactly("현황 가", "2", "2", "3", "3", "0", "0", "1", "1", "0", "1", "1", "2", "2", "3", "2", "1", "8",
                    "1", "1");
            assertThat(cells(gaps.get(4))).containsExactly("현황 나", "1", "1", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "1", "0", "0", "1", "2",
                    "0", "0");
            assertThat(gaps.stream().map(row -> cells(row).get(0))).contains("필수 칸 빈 항목: " + Gap.UNDOCUMENTED.rule());

            List<Row> trend = sheets.get(5);
            assertThat(cells(trend.get(1))).containsExactly("주 (월요일)", "생성", "제출", "확인완료");
            assertThat(cells(trend.get(9)).get(0)).isEqualTo(monday.toString());
        }

        TestResponse narrowed = session(viewer).get("/api/projects/" + p + "/status/export?biz=" + sb + "&system=" + system);
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(narrowed.body()))) {
            List<Row> first = wb.getSheets().findFirst().orElseThrow().read();
            assertThat(cells(first.get(0)).get(0)).startsWith("현황 · 업무 현황 나 · 현행 시스템 현행 가 · ");
            assertThat(first).hasSize(2 + 2 + 1);
        }
        assertThat(session(viewer).get("/api/projects/" + p + "/status/export?biz=999999").status()).isEqualTo(400);
    }

    @Test
    void bothWorkbooksCountEach업무s해당없음Beside요구사항없는신규항목_outsideIts합계() throws IOException {
        assertThat(gapActions.setAside(ba, p, List.of(ids.get("t1")), "기술 테이블").changed()).isEqualTo(1);
        String rule = "해당 없음: 사유와 함께 정해 누락에서 뺀 항목입니다. 요구사항이 필요 없는 신규 항목과 산출물이 필요 없는 IT 요건입니다. 합계에 넣지 않고 따로 셉니다.";

        TestResponse r = session(viewer).get("/api/projects/" + p + "/status/export");
        assertThat(r.status()).isEqualTo(200);
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(r.body()))) {
            List<Row> gaps = wb.getSheets().skip(4).findFirst().orElseThrow().read();
            int at = cells(gaps.get(1)).indexOf("요구사항 없는 신규 항목");
            assertThat(cells(gaps.get(2)).subList(at, at + 2)).as("t1 was its only 누락: no type column is left").containsExactly("합계", "해당 없음");
            assertThat(cells(gaps.get(3)).getFirst()).isEqualTo("현황 가");
            assertThat(cells(gaps.get(3)).subList(at, at + 2)).containsExactly("0", "1");
            assertThat(gaps.get(3).getCell(at + 1).getType()).as("a count is a number").isEqualTo(CellType.NUMBER);
            assertThat(cells(gaps.get(4)).subList(at, at + 2)).as("현황 나").containsExactly("0", "0");
            assertThat(cells(gaps.get(5)).subList(at, at + 2)).as("합계").containsExactly("0", "1");
            assertThat(gaps.stream().map(row -> cells(row).get(0))).contains(rule);
        }

        TestResponse weekly = session(viewer).get("/api/projects/" + p + "/status/weekly/export?week=" + monday);
        assertThat(weekly.status()).isEqualTo(200);
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(weekly.body()))) {
            List<Row> summary = wb.getSheets().findFirst().orElseThrow().read();
            List<String> firsts = summary.stream().map(row -> cells(row).get(0)).toList();
            int title = firsts.indexOf("누락 점검");
            int at = cells(summary.get(title + 1)).indexOf("요구사항 없는 신규 항목");
            assertThat(cells(summary.get(title + 2)).subList(at, at + 2)).containsExactly("합계", "해당 없음");
            assertThat(cells(summary.get(title + 3)).getFirst()).isEqualTo("현황 가");
            assertThat(cells(summary.get(title + 3)).subList(at, at + 2)).containsExactly("0", "1");
            assertThat(firsts).contains(rule);
        }
    }

    private static double rate(Row row, int c) {
        assertThat(row.getCell(c).getType()).as("a rate is a number").isEqualTo(CellType.NUMBER);
        return row.getCell(c).asNumber().doubleValue();
    }

    private static List<String> cells(Row row) {
        List<String> out = new ArrayList<>();
        for (int c = 0; c < row.getCellCount(); c++) out.add(row.getCell(c) == null ? "" : row.getCell(c).getText());
        return out;
    }

    @Test
    void theGapIdsOfOneTypeAreTheItemsTheCountCounts() {
        JsonNode untested = get(admin, "/api/projects/" + p + "/status/gaps/UNTESTED?type=TABLE");
        assertThat(untested.path("ids").valueStream().map(JsonNode::asLong).toList()).containsExactlyElementsOf(idsOf("t1"));
        assertThat(get(admin, "/api/projects/" + p + "/status/gaps/IMPACT?type=PROGRAM").path("ids").valueStream().map(JsonNode::asLong).toList())
                .containsExactlyElementsOf(idsOf("program2"));
        assertThat(get(admin, "/api/projects/" + p + "/status/gaps/BIZ_WITHOUT_BA?type=SCREEN").path("ids")).isEmpty();
        assertThat(ChronoUnit.SECONDS.between(Instant.parse(untested.path("at").asString()), clock.instant())).isLessThan(5);
        assertThat(untested.path("required")).as("only 문서화 미완료 names fields").isEmpty();
    }

    @Test
    void the문서화미완료RowsComeWithTheFieldsEach업무MustFill() {
        templates.setHidden(admin, p, ItemType.SCREEN, sb, Set.of("content"));
        templates.addBizField(admin, p, ItemType.SCREEN, sa, "검토자", FieldType.TEXT, Map.of(), true);
        JsonNode undocumented = get(admin, "/api/projects/" + p + "/status/gaps/UNDOCUMENTED?type=SCREEN");
        assertThat(undocumented.path("ids").valueStream().map(JsonNode::asLong).toList()).as("screen1 lacks 현황 가's 검토자")
                .containsExactlyInAnyOrderElementsOf(idsOf("screen1", "screen2", "screen3"));
        Map<String, List<String>> keys = new TreeMap<>();
        undocumented.path("required").forEach(r -> keys.put(bizName(r.path("bizId")), r.path("keys").valueStream().map(JsonNode::asString).toList()));
        assertThat(keys.keySet()).containsExactly("-", "SA", "SB");
        assertThat(keys.get("-")).containsExactly("screen_type", "content");
        assertThat(keys.get("SA")).hasSize(3).startsWith("screen_type", "content");
        assertThat(keys.get("SB")).containsExactly("screen_type");
    }

    private static List<String> keys(JsonNode object) {
        List<String> out = new ArrayList<>();
        object.propertyNames().forEach(out::add);
        return out;
    }

}
