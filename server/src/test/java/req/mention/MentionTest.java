package req.mention;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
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
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * §6.8: a body's #item and @person chips. The body is the truth; each write of a rich text field replaces the field's
 * rows of {@code item_mention}, 연결 shows them both ways, a person newly named hears of it, and chips read their items
 * in one call.
 */
class MentionTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired MentionIndex index;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired List<LaneHandler> lanes;
    @Autowired ApplicationContext context;

    private long p;
    private String bizCode;
    private String baLogin;
    private UserPrincipal ba;
    private UserPrincipal dev;
    private UserPrincipal dev2;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        p = projects.createProject("MT" + UUID.randomUUID().toString().substring(0, 8), "멘션", null);
        bizCode = "MN" + UUID.randomUUID().toString().substring(0, 4).toUpperCase();
        long biz = projects.createBiz(p, bizCode, "멘션 업무").id();
        baLogin = uniqueLogin();
        ba = person(baLogin, Role.BA, biz);
        dev = person(uniqueLogin(), Role.DEV, biz);
        dev2 = person(uniqueLogin(), Role.DEV, biz);
        drain();
    }

    private UserPrincipal person(String login, Role role, long biz) {
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        projects.assignBiz(id, Set.of(biz));
        directory.invalidate(id);
        return directory.principal(id);
    }

    // ---- bodies

    private static Map<String, Object> text(String s) {
        return Map.of("type", "text", "text", s);
    }

    private static Map<String, Object> chip(String type, long id, String label) {
        Map<String, Object> attrs = new LinkedHashMap<>();
        attrs.put("id", id);
        attrs.put("label", label);
        return Map.of("type", type, "attrs", attrs);
    }

    private static Map<String, Object> item(long id) {
        return chip("itemMention", id, "항목 " + id);
    }

    private static Map<String, Object> user(UserPrincipal u) {
        return chip("userMention", u.id(), u.displayName());
    }

    /** A body of one paragraph: "본문 " then each node. */
    private static Map<String, Object> body(Map<?, ?>... inline) {
        List<Object> content = new ArrayList<>();
        content.add(text("본문 "));
        content.addAll(List.of(inline));
        return Map.of("doc", Map.of("type", "doc", "content", List.of(Map.of("type", "paragraph", "content", content))));
    }

    private long create(long project, UserPrincipal u, ItemType type, String name, Map<String, Object> more) {
        Map<String, Object> values = new HashMap<>(Map.of("name", name, "biz", bizCode));
        values.putAll(more);
        BatchResult r = items.apply(u, project, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private long create(ItemType type, String name) {
        return create(p, ba, type, name, Map.of());
    }

    private long requirement(Map<String, Object> content) {
        return create(p, ba, ItemType.BA_REQ, "요구사항 " + UUID.randomUUID().toString().substring(0, 6), Map.of("fields.content", content));
    }

    private void write(UserPrincipal u, long id, Object content) {
        clock.advance(Duration.ofSeconds(1));
        BatchResult r = items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, "fields.content", content)), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
    }

    private void trash(long id) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of())).rejected()).isEmpty();
    }

    /** The targets the item's {@code content} mentions, as rows. */
    private Set<Long> rows(long source) {
        return Set.copyOf(jdbc.sql("select target_id from item_mention where source_id = ? and field_key = 'content'").param(source)
                .query(Long.class).list());
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    private List<String> notes(UserPrincipal u) {
        return jdbc.sql("select kind || ':' || item_id || ':' || actor_id from notification where user_id = ? and project_id = ? order by id")
                .param(u.id()).param(p).query(String.class).list();
    }

    private TestSession session(String login) {
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
        return s;
    }

    // ---- the rows

    @Test
    void writingAFieldRecordsWhatItMentionsAndTakingAChipOutTakesItsRowOut() {
        long screen = create(ItemType.SCREEN, "로그인 화면");
        long program = create(ItemType.PROGRAM, "로그인 처리");
        long req = requirement(body(item(screen), text(" 과 "), item(program)));
        assertThat(rows(req)).as("a create records its body").containsExactlyInAnyOrder(screen, program);

        write(ba, req, body(item(screen)));
        assertThat(rows(req)).containsExactly(screen);

        write(ba, req, "평문으로 바꿈");
        assertThat(rows(req)).as("a body with no chip has no rows").isEmpty();
    }

    @Test
    void anIdOfNoItemOfTheProjectStaysInTheBodyAndRecordsNothing() {
        long other = projects.createProject("MO" + UUID.randomUUID().toString().substring(0, 8), "다른 프로젝트", null);
        projects.createBiz(other, bizCode, "다른 업무");
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long foreign = create(other, admin, ItemType.SCREEN, "남의 화면", Map.of());
        long screen = create(ItemType.SCREEN, "내 화면");
        long req = requirement(body(item(foreign), item(987_654_321L), item(screen)));

        assertThat(rows(req)).containsExactly(screen);
        String stored = jdbc.sql("select fields -> 'content' ->> 'text' from item where id = ?").param(req).query(String.class).single();
        assertThat(stored).isEqualTo("본문 #항목 " + foreign + "#항목 987654321#항목 " + screen);

        write(ba, req, body(item(req), item(screen)));
        assertThat(rows(req)).as("an item does not mention itself").containsExactly(screen);
    }

    @Test
    void replacingTwiceLeavesTheSameRows() {
        long screen = create(ItemType.SCREEN, "화면 하나");
        long program = create(ItemType.PROGRAM, "프로그램 하나");
        long req = requirement(body());
        transactionally(() -> index.replace(req, "content", List.of(screen, program)));
        transactionally(() -> index.replace(req, "content", List.of(screen, program)));
        assertThat(rows(req)).containsExactlyInAnyOrder(screen, program);
        transactionally(() -> index.replace(req, "content", List.of()));
        assertThat(rows(req)).isEmpty();
    }

    private void transactionally(Runnable r) {
        new org.springframework.transaction.support.TransactionTemplate(context.getBean(org.springframework.transaction.PlatformTransactionManager.class))
                .executeWithoutResult(s -> r.run());
    }

    // ---- 연결

    @Test
    void connectionsShowWhatTheBodyMentionsAndWhereTheItemIsMentioned_trashedSourcesHidden() {
        long screen = create(ItemType.SCREEN, "주문 화면");
        long req = requirement(body(item(screen)));
        long gone = requirement(body(item(screen)));
        trash(gone);
        TestSession s = session(baLogin);

        JsonNode mine = s.get("/api/items/" + req + "/mentions").json();
        assertThat(mine.path("mentions")).hasSize(1);
        JsonNode m = mine.path("mentions").get(0);
        assertThat(m.path("item").path("id").asLong()).isEqualTo(screen);
        assertThat(m.path("item").path("name").asString()).isEqualTo("주문 화면");
        assertThat(m.path("item").path("status").isNull()).isFalse();
        assertThat(m.path("item").path("code").asString()).isNotBlank();
        assertThat(m.path("field").asString()).isEqualTo("content");
        assertThat(m.path("fieldLabel").asString()).isEqualTo("요구사항");
        assertThat(mine.path("mentionedBy")).isEmpty();

        JsonNode theirs = s.get("/api/items/" + screen + "/mentions").json();
        assertThat(theirs.path("mentions")).isEmpty();
        List<Long> by = new ArrayList<>();
        theirs.path("mentionedBy").forEach(x -> by.add(x.path("item").path("id").asLong()));
        assertThat(by).as("the trashed requirement does not show").containsExactly(req);
        assertThat(theirs.path("mentionedBy").get(0).path("fieldLabel").asString()).isEqualTo("요구사항");

        trash(screen);
        assertThat(s.get("/api/items/" + req + "/mentions").json().path("mentions")).as("nor a trashed target").isEmpty();
    }

    // ---- @person

    @Test
    void aPersonNewlyMentionedHearsOnce_theSameBodyAgainTellsNoOne_theWriterNever() {
        long req = requirement(body(text("초안")));
        drain();
        write(ba, req, body(user(dev), user(ba)));
        drain();
        assertThat(notes(dev)).containsExactly("TEXT_MENTION:" + req + ":" + ba.id());
        assertThat(notes(ba)).as("the writer mentioned themselves").isEmpty();

        write(ba, req, body(user(dev), user(ba), text(" 다시 저장")));
        drain();
        assertThat(notes(dev)).as("still mentioned, not newly").hasSize(1);

        write(ba, req, body(user(dev), user(dev2)));
        drain();
        assertThat(notes(dev)).hasSize(1);
        assertThat(notes(dev2)).containsExactly("TEXT_MENTION:" + req + ":" + ba.id());

        TestResponse page = session(jdbc.sql("select login from app_user where id = ?").param(dev2.id()).query(String.class).single())
                .get("/api/projects/" + p + "/notifications");
        JsonNode n = page.json().path("items").get(0);
        assertThat(n.path("kind").asString()).isEqualTo("TEXT_MENTION");
        assertThat(n.path("opens").asString()).as("a click opens the item").isEqualTo("item");
        assertThat(n.path("summary").asString()).contains(ba.displayName()).contains("언급");
    }

    @Test
    void aCreateThatMentionsSomeoneTellsThem_anUnknownIdTellsNoOne() {
        long req = requirement(body(user(dev), chip("userMention", 987_654_321L, "없는 사람")));
        drain();
        assertThat(notes(dev)).containsExactly("TEXT_MENTION:" + req + ":" + ba.id());
        assertThat(jdbc.sql("select count(*) from notification where user_id = 987654321").query(Long.class).single()).isZero();
    }

    // ---- the chips' lookup

    @Test
    void refsGiveCodeNameAndStatusOfTheProjectsLiveItemsInOneCall() {
        long screen = create(ItemType.SCREEN, "조회 화면");
        long req = requirement(body());
        long gone = create(ItemType.PROGRAM, "지운 프로그램");
        trash(gone);
        long other = projects.createProject("MR" + UUID.randomUUID().toString().substring(0, 8), "남의", null);
        projects.createBiz(other, bizCode, "남의 업무");
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long foreign = create(other, admin, ItemType.SCREEN, "남의 화면", Map.of());

        TestResponse r = session(baLogin).get("/api/projects/" + p + "/items/refs?ids=" + screen + "," + req + "," + gone + "," + foreign);
        assertThat(r.status()).isEqualTo(200);
        Map<Long, JsonNode> byId = new LinkedHashMap<>();
        r.json().forEach(x -> byId.put(x.path("id").asLong(), x));
        assertThat(byId.keySet()).containsExactlyInAnyOrder(screen, req);
        assertThat(byId.get(req).path("status").asString()).isEqualTo("작성중");
        assertThat(byId.get(req).path("type").asString()).isEqualTo("BA_REQ");
        assertThat(byId.get(screen).path("name").asString()).isEqualTo("조회 화면");
        assertThat(byId.get(screen).has("status")).isTrue();
    }

    // ---- 추천

    @Test
    void aMentionedItemTheLinkCouldJoinComesFirstInTheSuggestionsBecauseABodyMentionsIt() {
        long named = create(ItemType.SCREEN, "계좌 잔고 조회 화면");
        long mentioned = create(ItemType.SCREEN, "엉뚱한 이름");
        long req = create(p, ba, ItemType.BA_REQ, "계좌 잔고 조회 화면", Map.of("fields.content", body(item(mentioned))));
        long elsewhere = requirement(body(text("다른 요구사항")));
        TestSession s = session(baLogin);

        JsonNode list = s.get("/api/items/" + req + "/link-suggestions?type=REQ_ITEM&dir=out&other=SCREEN").json();
        assertThat(list.get(0).path("item").path("id").asLong()).isEqualTo(mentioned);
        assertThat(why(list.get(0))).first().isEqualTo("MENTION");
        assertThat(ids(list)).as("the text still finds the one named like it").contains(named);

        JsonNode back = s.get("/api/items/" + mentioned + "/link-suggestions?type=REQ_ITEM&dir=in&other=BA_REQ").json();
        assertThat(back.get(0).path("item").path("id").asLong()).as("the screen's side: the requirement whose body mentions it").isEqualTo(req);
        assertThat(why(back.get(0))).first().isEqualTo("MENTION");
        assertThat(ids(back)).doesNotContain(elsewhere);

        assertThat(s.post("/api/links", Map.of("type", "REQ_ITEM", "fromId", req, "toId", mentioned, "attrs", Map.of())).status()).isEqualTo(200);
        assertThat(ids(s.get("/api/items/" + req + "/link-suggestions?type=REQ_ITEM&dir=out&other=SCREEN").json()))
                .as("once linked it is no longer suggested").doesNotContain(mentioned);
    }

    private static List<String> why(JsonNode suggestion) {
        List<String> out = new ArrayList<>();
        suggestion.path("why").forEach(w -> out.add(w.asString()));
        return out;
    }

    private static List<Long> ids(JsonNode list) {
        List<Long> out = new ArrayList<>();
        list.forEach(x -> out.add(x.path("item").path("id").asLong()));
        return out;
    }
}
