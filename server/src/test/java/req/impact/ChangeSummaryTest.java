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

    /** Finding 1: a link beside an edit leaves the 영향확인 to the edit. */
    @Test
    void aLinkAddedBesideAnEditRaisesNothingOfItsOwn() {
        long req = create(ba, new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 한도", "biz", biz)));
        drain();
        edit(ba, new FieldEdit(columns.get("C0"), "fields.length", "20"));
        clock.advance(Duration.ofSeconds(1));
        links.add(ba, LinkType.REQ_ITEM, req, table, Map.of());
        drain();

        assertThat(reason(program)).isEqualTo("C0 길이: 없음 → 20");
    }

    /** Finding 1 and 3: a 테이블 added to my 프로그램 raises no 영향확인 anywhere, and tells me, its 담당, what was added. */
    @Test
    void aLinkRaisesNo영향확인_andTellsTheOwnerOfTheItemItLandsOn() {
        long other = create(admin, new NewItem(ItemType.TABLE, null, null, Map.of("name", "고객", "biz", biz, "origin", "NEW")));
        drain();
        readAll(dev);
        long flags = flags();
        links.add(ba, LinkType.USES, program, other, Map.of());
        drain();

        assertThat(flags()).isEqualTo(flags);
        JsonNode note = unread(dev, "LINKED");
        assertThat(note.path("item").path("id").asLong()).isEqualTo(program);
        assertThat(note.path("changes").asString()).isEqualTo(code(program) + " 사용 추가: " + code(other));
    }

    /**
     * An IT 요건 is a requirement like a BA 요구사항: linked to a 프로그램 by REQ_ITEM it tells the 프로그램's 담당 and raises
     * nothing; its edit flags the 프로그램, saying what changed.
     */
    @Test
    void anIt요건TellsAndFlagsLikeABa요구사항() {
        long it = create(ba, new NewItem(ItemType.IT_REQ, null, null, Map.of("name", "조회 응답 2초 이내", "biz", biz)));
        drain();
        readAll(dev);
        long flags = flags();
        links.add(ba, LinkType.REQ_ITEM, it, program, Map.of());
        drain();
        assertThat(flags()).isEqualTo(flags);
        assertThat(unread(dev, "LINKED").path("changes").asString()).isEqualTo(code(program) + " 관련 요구사항 추가: " + code(it));

        edit(ba, new FieldEdit(it, "name", "조회 응답 1초 이내"));
        drain();
        assertThat(reason(program)).isEqualTo("이름: 조회 응답 2초 이내 → 조회 응답 1초 이내");
    }

    /** Finding 1: 논리 엔터티 ↔ 물리 테이블 is kept in history only. */
    @Test
    void aMapsLinkTellsNobodyAndRaisesNothing() {
        long entity = create(admin, new NewItem(ItemType.ENTITY, null, null, Map.of("name", "주문 엔터티", "biz", biz, "owner", dev.id())));
        drain();
        readAll(ba);
        readAll(dev);
        long flags = flags();
        links.add(admin, LinkType.MAPS, entity, table, Map.of());
        drain();

        assertThat(flags()).isEqualTo(flags);
        assertThat(unreadCount(ba)).isZero();
        assertThat(unreadCount(dev)).isZero();
    }

    /**
     * D1 concern 1: links made one at a time, as a setup by hand or through the API makes them, to items one person owns
     * are one unread note per person who linked, not one per item; it names each link with its item.
     */
    @Test
    void linksMadeOneAtATimeAreOneUnreadNotePerPersonWhoLinked() {
        long second = create(admin, new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "주문 취소", "biz", biz, "owner", dev.id())));
        long req = create(ba, new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 한도", "biz", biz)));
        long other = create(admin, new NewItem(ItemType.TABLE, null, null, Map.of("name", "고객", "biz", biz, "origin", "NEW")));
        drain();
        readAll(dev);
        links.add(ba, LinkType.REQ_ITEM, req, program, Map.of());
        drain();
        links.add(ba, LinkType.REQ_ITEM, req, second, Map.of());
        drain();
        links.add(ba, LinkType.USES, program, other, Map.of());
        drain();

        List<JsonNode> notes = unreadOf(dev);
        assertThat(notes).as("one per person who linked, not one per item").hasSize(1);
        String name = jdbc.sql("select display_name from app_user where id = ?").param(ba.id()).query(String.class).single();
        assertThat(notes.getFirst().path("kind").asString()).isEqualTo("LINKED");
        assertThat(notes.getFirst().path("summary").asString()).isEqualTo(name + "님이 연결 3건을 바꿨습니다");
        assertThat(notes.getFirst().path("changes").asString()).isEqualTo(code(program) + " 관련 요구사항 추가: " + code(req) + ", "
                + code(second) + " 관련 요구사항 추가: " + code(req) + ", " + code(program) + " 사용 추가: " + code(other));

        links.add(admin, LinkType.USES, second, other, Map.of());
        drain();
        assertThat(unreadOf(dev)).as("another person's links are their own note").hasSize(2);
        readAll(dev);
        links.add(ba, LinkType.USES, second, create(admin, new NewItem(ItemType.TABLE, null, null, Map.of("name", "상품", "biz", biz, "origin", "NEW"))), Map.of());
        drain();
        assertThat(unread(dev, "LINKED").path("summary").asString()).as("read, the next link starts a new note")
                .isEqualTo(name + "님이 " + code(second) + " 연결을 바꿨습니다");
    }

    /**
     * L1 concern 1: a link note opens what it holds, by the item each link landed on (a 컬럼's on its 테이블), each line
     * with the item at its other end; the first 50 lines, then how many more.
     */
    @Test
    void aLinkNoteListsItsLinksByItem() {
        long second = create(admin, new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "주문 취소", "biz", biz, "owner", dev.id())));
        long owned = create(admin, new NewItem(ItemType.TABLE, null, null, Map.of("name", "고객", "biz", biz, "origin", "NEW", "owner", dev.id())));
        long column = create(admin, new NewItem(ItemType.TABLE_COLUMN, owned, null, Map.of("code", "C0", "name", "고객 번호")));
        long req = create(ba, new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 한도", "biz", biz)));
        List<NewItem> many = new ArrayList<>();
        for (int i = 0; i < 53; i++) many.add(new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "조회 " + i, "biz", biz, "owner", dev.id())));
        List<Long> programs = items.apply(admin, p, new Batch(many, List.of(), List.of(), List.of(), List.of())).createdIds();
        drain();
        readAll(dev);
        links.add(ba, LinkType.REQ_ITEM, req, program, Map.of());
        links.add(ba, LinkType.USES, program, owned, Map.of());
        links.add(ba, LinkType.REQ_ITEM, req, column, Map.of());
        links.add(ba, LinkType.REQ_ITEM, req, second, Map.of());
        drain();

        TestSession s = session(dev);
        JsonNode note = unread(dev, "LINKED");
        assertThat(note.path("opens").asString()).isEqualTo("links");
        JsonNode list = s.get("/api/notifications/" + note.path("id").asLong() + "/links").json();
        assertThat(list.path("summary").asString()).isEqualTo(note.path("summary").asString());
        List<String> groups = new ArrayList<>();
        for (JsonNode g : list.path("groups")) {
            StringBuilder line = new StringBuilder(g.path("item").path("code").asString() + ":");
            for (JsonNode l : g.path("lines")) line.append(" ").append(l.path("what").asString()).append(" ").append(l.path("other").path("code").asString());
            groups.add(line.toString());
        }
        assertThat(groups).containsExactly(
                code(program) + ": 관련 요구사항 추가 " + code(req) + " 사용 추가 " + code(owned),
                code(owned) + ": C0 관련 요구사항 추가 " + code(req),
                code(second) + ": 관련 요구사항 추가 " + code(req));
        assertThat(list.path("groups").get(0).path("item").path("id").asLong()).isEqualTo(program);
        assertThat(list.path("groups").get(0).path("lines").get(1).path("other").path("id").asLong()).isEqualTo(owned);
        assertThat(list.path("more").asInt()).isZero();
        assertThat(session(ba).get("/api/notifications/" + note.path("id").asLong() + "/links").status()).as("not theirs").isEqualTo(404);

        links.addTargets(ba, LinkType.REQ_ITEM, req, programs);
        drain();
        JsonNode full = s.get("/api/notifications/" + unread(dev, "LINKED").path("id").asLong() + "/links").json();
        int shown = 0;
        for (JsonNode g : full.path("groups")) shown += g.path("lines").size();
        assertThat(shown).isEqualTo(50);
        assertThat(full.path("groups").size()).isEqualTo(3 + 50 - 4);
        assertThat(full.path("more").asInt()).isEqualTo(4 + 53 - 50);
    }

    /** Finding 1: one batch of links to items one person owns is one note to them, naming each item. */
    @Test
    void oneBatchOfLinksIsOneNoteToEachPerson() {
        long second = create(admin, new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "주문 취소", "biz", biz, "owner", dev.id())));
        long third = create(admin, new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "주문 변경", "biz", biz, "owner", dev.id())));
        long req = create(ba, new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 한도", "biz", biz)));
        drain();
        readAll(dev);
        links.addTargets(ba, LinkType.REQ_ITEM, req, List.of(program, second, third));
        drain();

        JsonNode note = unread(dev, "LINKED");
        String name = jdbc.sql("select display_name from app_user where id = ?").param(ba.id()).query(String.class).single();
        assertThat(note.path("summary").asString()).isEqualTo(name + "님이 연결 3건을 바꿨습니다");
        assertThat(note.path("changes").asString()).isEqualTo(code(program) + " 관련 요구사항 추가: " + code(req) + ", " + code(second)
                + " 관련 요구사항 추가: " + code(req) + ", " + code(third) + " 관련 요구사항 추가: " + code(req));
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

    /** Finding 1: "같은 내용 모두 확인" confirms every open row of the same kind of change at once, after saying how many. */
    @Test
    void rowsOfTheSameChangeAreConfirmedAtOnceAndNoOther() {
        long second = create(admin, new NewItem(ItemType.TABLE, null, null, Map.of("name", "배송", "biz", biz, "origin", "NEW", "owner", ba.id())));
        long column = create(admin, new NewItem(ItemType.TABLE_COLUMN, second, null, Map.of("code", "D0", "name", "배송 번호", "fields.data_type", "VARCHAR")));
        long third = create(admin, new NewItem(ItemType.TABLE, null, null, Map.of("name", "반품", "biz", biz, "origin", "NEW", "owner", ba.id())));
        long fourth = create(admin, new NewItem(ItemType.TABLE, null, null, Map.of("name", "교환", "biz", biz, "origin", "NEW", "owner", ba.id())));
        long fourthColumn = create(admin, new NewItem(ItemType.TABLE_COLUMN, fourth, null, Map.of("code", "E0", "name", "교환 번호", "fields.data_type", "VARCHAR")));
        long other = create(admin, new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "배송 조회", "biz", biz, "owner", dev.id())));
        links.add(admin, LinkType.USES, other, second, Map.of());
        links.add(admin, LinkType.USES, other, third, Map.of());
        links.add(admin, LinkType.USES, other, fourth, Map.of());
        drain();
        edit(ba, new FieldEdit(columns.get("C0"), "fields.length", "20"));
        drain();
        edit(ba, new FieldEdit(column, "fields.length", "20"));
        drain();
        edit(ba, new FieldEdit(fourthColumn, "fields.length", "8"));
        drain();
        edit(ba, new FieldEdit(third, "name", "반품 원장"));
        drain();

        TestSession s = session(dev);
        JsonNode rows = s.get("/api/projects/" + p + "/todo").json().path("recheck");
        assertThat(rows.size()).isEqualTo(4);
        JsonNode length = rows.get(2);
        assertThat(length.path("source").path("id").asLong()).isEqualTo(second);
        assertThat(length.path("same").path("rows").asInt()).as("없음 → 20 twice; 없음 → 8 is another change (D1 concern 2)").isEqualTo(2);
        assertThat(length.path("same").path("items").asInt()).isEqualTo(2);
        assertThat(rows.get(1).path("source").path("id").asLong()).isEqualTo(fourth);
        assertThat(rows.get(1).path("same").path("rows").asInt()).isEqualTo(1);
        assertThat(rows.get(0).path("same").path("rows").asInt()).isEqualTo(1);
        JsonNode reason = s.get("/api/items/" + program + "/flow").json().path("impact").path("reasons").get(0);
        assertThat(reason.path("same").path("rows").asInt()).isEqualTo(2);
        String kind = length.path("kind").asString();

        JsonNode asked = s.get("/api/items/" + second + "/impact/same?kind=" + java.net.URLEncoder.encode(kind, java.nio.charset.StandardCharsets.UTF_8)).json();
        assertThat(asked.path("rows").asInt()).isEqualTo(2);
        assertThat(asked.path("items").asInt()).isEqualTo(2);
        assertThat(asked.path("codes").valueStream().map(JsonNode::asString).toList()).as("what 모두 확인 clears, by code")
                .containsExactlyElementsOf(java.util.stream.Stream.of(code(program), code(other)).sorted().toList());

        assertThat(s.post("/api/items/" + second + "/impact/same/ack", Map.of("kind", kind)).json().path("cleared").asInt()).isEqualTo(2);
        JsonNode left = s.get("/api/projects/" + p + "/todo").json().path("recheck");
        assertThat(left.valueStream().map(r -> r.path("source").path("id").asLong()).toList()).containsExactlyInAnyOrder(third, fourth);
    }

    /** A change whose lines carry no values to compare (a delete, a rich text) is its own: no kind. */
    @Test
    void aChangeWithoutValuesHasNoKind() {
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(), List.of(columns.get("C6")), List.of(), List.of())).rejected()).isEmpty();
        drain();
        JsonNode rows = session(dev).get("/api/projects/" + p + "/todo").json().path("recheck");
        assertThat(rows.get(0).path("kind").isNull() || rows.get(0).path("kind").isMissingNode()).as(rows.toString()).isTrue();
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

    private String code(long item) {
        return jdbc.sql("select code from item where id = ?").param(item).query(String.class).single();
    }

    private long flags() {
        return jdbc.sql("select count(*) from impact_flag where project_id = ?").param(p).query(Long.class).single();
    }

    private void readAll(UserPrincipal u) {
        jdbc.sql("update notification set read_at = now() where user_id = ? and read_at is null").param(u.id()).update();
    }

    private List<JsonNode> unreadOf(UserPrincipal u) {
        List<JsonNode> out = new ArrayList<>();
        session(u).get("/api/projects/" + p + "/notifications").json().path("items").forEach(n -> {
            if (!n.path("read").asBoolean()) out.add(n);
        });
        return out;
    }

    private long unreadCount(UserPrincipal u) {
        return unreadOf(u).size();
    }

    private JsonNode unread(UserPrincipal u, String kind) {
        List<JsonNode> out = unreadOf(u).stream().filter(n -> n.path("kind").asString().equals(kind)).toList();
        assertThat(out).hasSize(1);
        return out.getFirst();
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
