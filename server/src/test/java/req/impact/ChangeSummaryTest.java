package req.impact;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.Lane;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * D1, F11: what a change did is kept with what it caused, and the bell, 내 할 일, the item's banner and its 개발 명세 say
 * it in the same words ("C0 길이: 없음 → 20").
 */
class ChangeSummaryTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired ApplicationContext context;
    @Autowired ImpactService impact;

    private UserPrincipal admin;
    private UserPrincipal ba;
    private UserPrincipal dev;
    private String biz;
    private long p;
    private long table;
    private long program;
    private final Map<String, Long> columns = new HashMap<>();

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("S" + UUID.randomUUID().toString().substring(0, 8), "변경 요약", null);
        biz = "D" + UUID.randomUUID().toString().substring(0, 3).toUpperCase();
        long b = projects.createBiz(p, biz, "요약업무").id();
        ba = person(Role.BA, b);
        dev = person(Role.DEV, b);
        table = create(admin, new NewItem(ItemType.TABLE, null, null, Map.of("name", "주문", "biz", biz, "origin", "NEW", "owner", ba.id())));
        for (int i = 0; i < 7; i++) {
            columns.put("C" + i, create(admin, new NewItem(ItemType.TABLE_COLUMN, table, null, Map.of("code", "C" + i, "name", "컬럼 " + i, "fields.data_type", "VARCHAR"))));
        }
        program = create(admin, new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "주문 등록", "biz", biz, "owner", dev.id())));
        links.add(admin, LinkType.USES, program, table, Map.of());
        drain();
    }

    @Test
    void aColumnsLengthReadsTheSameInTheBellTodoBannerAndSpec() {
        edit(ba, new FieldEdit(columns.get("C0"), "fields.length", "20"));
        drain();

        TestSession s = session(dev);
        JsonNode note = only(s.get("/api/projects/" + p + "/notifications").json().path("items"), "IMPACT");
        assertThat(note.path("changes").asString()).isEqualTo("C0 길이: 없음 → 20");
        assertThat(s.get("/api/projects/" + p + "/todo").json().path("recheck").get(0).path("summary").asString()).isEqualTo("C0 길이: 없음 → 20");
        assertThat(s.get("/api/items/" + program + "/flow").json().path("impact").path("reasons").get(0).path("summary").asString())
                .isEqualTo("C0 길이: 없음 → 20");
        assertThat(s.get("/api/items/" + program + "/spec").json().path("impact").path(String.valueOf(program)).get(0).path("summary").asString())
                .isEqualTo("C0 길이: 없음 → 20");
    }

    @Test
    void aLinkAddedIsAChangeOfTheItemThatDependsOnIt() {
        long req = create(ba, new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 한도", "biz", biz)));
        drain();
        String code = jdbc.sql("select code from item where id = ?").param(req).query(String.class).single();
        edit(ba, new FieldEdit(columns.get("C0"), "fields.length", "20"));
        clock.advance(Duration.ofSeconds(1));
        links.add(ba, LinkType.REQ_ITEM, req, table, Map.of());
        drain();

        assertThat(reason(program)).isEqualTo("C0 길이: 없음 → 20, 관련 요구사항 추가: " + code);
    }

    @Test
    void laterEditsOfOneFieldKeepTheFirstValueAndAValueBackWhereItWasGoes() {
        edit(ba, new FieldEdit(columns.get("C0"), "fields.length", "20"));
        drain();
        clock.advance(Duration.ofMinutes(11));
        edit(ba, new FieldEdit(columns.get("C0"), "fields.length", "30"), new FieldEdit(columns.get("C1"), "fields.length", "8"));
        drain();
        assertThat(reason(program)).isEqualTo("C0 길이: 없음 → 30, C1 길이: 없음 → 8");

        clock.advance(Duration.ofMinutes(11));
        edit(ba, new FieldEdit(columns.get("C1"), "fields.length", null));
        drain();
        assertThat(reason(program)).isEqualTo("C0 길이: 없음 → 30");
    }

    @Test
    void manyChangesNameFiveThenHowManyMore() {
        List<FieldEdit> edits = new ArrayList<>();
        for (int i = 0; i < 7; i++) edits.add(new FieldEdit(columns.get("C" + i), "fields.length", String.valueOf(10 + i)));
        edit(ba, edits.toArray(FieldEdit[]::new));
        drain();

        assertThat(reason(program)).isEqualTo("C0 길이: 없음 → 10, C1 길이: 없음 → 11, C2 길이: 없음 → 12, C3 길이: 없음 → 13, "
                + "C4 길이: 없음 → 14 외 2건");
    }

    /** A change of 30 컬럼 made twice: the second folds into the first, so "외 N건" counts each 컬럼 once. */
    @Test
    void aWideChangeMadeTwiceCountsEachThingOnce() {
        for (int i = 7; i < 30; i++) {
            columns.put("C" + i, create(admin, new NewItem(ItemType.TABLE_COLUMN, table, null, Map.of("code", "C" + i, "name", "컬럼 " + i, "fields.data_type", "VARCHAR"))));
        }
        drain();
        for (int w = 0; w < 2; w++) {
            clock.advance(Duration.ofMinutes(11));
            List<FieldEdit> edits = new ArrayList<>();
            for (int i = 0; i < 30; i++) edits.add(new FieldEdit(columns.get("C" + i), "fields.length", String.valueOf(10 + w)));
            edit(ba, edits.toArray(FieldEdit[]::new));
            drain();
        }

        assertThat(reason(program)).isEqualTo("C0 길이: 없음 → 11, C1 길이: 없음 → 11, C2 길이: 없음 → 11, C3 길이: 없음 → 11, "
                + "C4 길이: 없음 → 11 외 25건");
    }

    /** Two flags of one source, one confirmed between two changes: each says what changed since it was raised. */
    @Test
    void eachFlagOfOneSourceSaysWhatChangedSinceItWasRaised() {
        long other = create(admin, new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "주문 조회", "biz", biz, "owner", dev.id())));
        links.add(admin, LinkType.USES, other, table, Map.of());
        drain();
        edit(ba, new FieldEdit(columns.get("C0"), "fields.length", "20"));
        drain();
        impact.acknowledge(dev, program);
        clock.advance(Duration.ofMinutes(11));
        edit(ba, new FieldEdit(columns.get("C1"), "fields.length", "8"));
        drain();

        assertThat(reason(program)).isEqualTo("C1 길이: 없음 → 8");
        assertThat(reason(other)).isEqualTo("C0 길이: 없음 → 20, C1 길이: 없음 → 8");
    }

    /** Finding 4: a sentence added past the 30th character of a long value reads as the end with the sentence. */
    @Test
    void anEditPastThe30thCharacterSaysWhatChanged() {
        String before = "주문 원장 테이블은 모든 주문의 상태와 금액을 날짜별로 저장한다.";
        edit(ba, new FieldEdit(table, "name", before));
        drain();
        impact.acknowledge(dev, program);
        clock.advance(Duration.ofMinutes(11));
        edit(ba, new FieldEdit(table, "name", before + " 음수 금액은 0으로 둔다."));
        drain();

        assertThat(reason(program)).isEqualTo("이름: …날짜별로 저장한다. → …날짜별로 저장한다. 음수 금액은 0으로 둔다.");
    }

    /** W2a: the change note of one edit of three columns names all three, not the last. */
    @Test
    void aCombinedChangeNoteNamesEveryChild() {
        edit(admin, new FieldEdit(columns.get("C0"), "fields.length", "20"), new FieldEdit(columns.get("C1"), "fields.length", "21"),
                new FieldEdit(columns.get("C2"), "fields.length", "22"));
        drain();

        JsonNode note = only(session(ba).get("/api/projects/" + p + "/notifications").json().path("items"), "CHANGE");
        assertThat(note.path("changes").asString()).isEqualTo("C0 길이: 없음 → 20, C1 길이: 없음 → 21, C2 길이: 없음 → 22");
        assertThat(note.path("summary").asString()).doesNotContain("마지막");
    }

    @Test
    void aDeletedChildAndAPlainFieldSayWhatHappened() {
        edit(ba, new FieldEdit(table, "name", "주문 원장"));
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(), List.of(columns.get("C6")), List.of(), List.of())).rejected()).isEmpty();
        drain();

        assertThat(reason(program)).isEqualTo("이름: 주문 → 주문 원장, C6 삭제");
    }

    private String reason(long item) {
        JsonNode reasons = session(dev).get("/api/items/" + item + "/flow").json().path("impact").path("reasons");
        assertThat(reasons.size()).isEqualTo(1);
        return reasons.get(0).path("summary").asString();
    }

    private static JsonNode only(JsonNode items, String kind) {
        List<JsonNode> out = new ArrayList<>();
        items.forEach(n -> {
            if (n.path("kind").asString().equals(kind)) out.add(n);
        });
        assertThat(out).hasSize(1);
        return out.getFirst();
    }

    private long create(UserPrincipal u, NewItem item) {
        BatchResult r = items.apply(u, p, new Batch(List.of(item), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void edit(UserPrincipal u, FieldEdit... edits) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(u, p, new Batch(List.of(), List.of(edits), List.of(), List.of(), List.of())).rejected()).isEmpty();
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        LaneHandler[] real = context.getBeansOfType(LaneHandler.class).values().stream()
                .filter(h -> h.lane() == Lane.IMPACT || h.lane() == Lane.NOTIFY).toArray(LaneHandler[]::new);
        RecordingLanes.with(context, real).drainNow();
    }

    private UserPrincipal person(Role role, long b) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        projects.assignBiz(id, Set.of(b));
        directory.invalidate(id);
        return directory.principal(id);
    }

    private TestSession session(UserPrincipal u) {
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", u.login(), "password", PW)).status()).isEqualTo(200);
        return s;
    }
}
