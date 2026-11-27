package req.inbox;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.Summary;
import req.flow.Action;
import req.flow.WorkflowService;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

/** The bell over REST: pages newest first, read, read-all with their pushes, the 90-day purge, and 확인 대기. */
class InboxTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(10);

    @Autowired Inbox inbox;
    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired WorkflowService workflow;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired PlatformTransactionManager txManager;

    private UserPrincipal admin;
    private long p;
    private long screen;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("B" + UUID.randomUUID().toString().substring(0, 8), "알림함", null);
        projects.createBiz(p, "MG", "증거금");
        screen = create(admin, ItemType.SCREEN, "화면");
    }

    private UserPrincipal person(Role role) {
        String login = uniqueLogin();
        createUser(login, role);
        return directory.principal(jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single());
    }

    private TestSession session(UserPrincipal u) {
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", u.login(), "password", PW)).status()).isEqualTo(200);
        return s;
    }

    private long create(UserPrincipal u, ItemType type, String name) {
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(type, null, null, Map.of("name", name, "biz", "MG", "fields.content", name + "의 내용"))), List.of(), List.of(),
                List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    /** {@code n} mentions of the user by admin, one second apart from {@code from}, of comments that are no longer there. */
    private void mentions(UserPrincipal u, int n, Instant from) {
        List<Note> notes = IntStream.range(0, n)
                .mapToObj(i -> new Note(u.id(), p, NoteKind.MENTION, screen, admin.id(), 1, from.plusSeconds(i), Map.of("threadId", i, "commentId", -1 - i)))
                .toList();
        new TransactionTemplate(txManager).executeWithoutResult(s -> inbox.write(notes));
    }

    private static List<JsonNode> list(JsonNode array) {
        List<JsonNode> out = new ArrayList<>();
        array.forEach(out::add);
        return out;
    }

    private int unread(TestSession s) {
        return s.get("/api/projects/" + p + "/notifications/unread").json().path("unread").asInt();
    }

    /** One user's notes about the screen: kind, count, read, and what they say changed. */
    private List<String> about(UserPrincipal u) {
        return jdbc.sql("select kind || ' ' || count || ' ' || (read_at is not null) || ' ' || coalesce(summary->'lines'->0->>'to', '-') from notification where user_id = ? and item_id = ? order by id")
                .param(u.id()).param(screen).query(String.class).list();
    }

    private void write(Note... notes) {
        new TransactionTemplate(txManager).executeWithoutResult(s -> inbox.write(List.of(notes)));
    }

    private Note told(UserPrincipal u, NoteKind kind, int count, String to) {
        clock.advance(Duration.ofSeconds(1));
        Summary said = Summary.of(new Summary.Line(screen + ":fields.length", "C0 길이", null, to, null));
        return new Note(u.id(), p, kind, screen, admin.id(), count, clock.instant(), Map.of(), said);
    }

    @Test
    void aChangeOfAnItemAndThe영향확인ItRaisesAreOneUnreadNote() {
        for (boolean changeFirst : List.of(true, false)) {
            UserPrincipal u = person(Role.DEV);
            Note change = told(u, NoteKind.CHANGE, 1, "20");
            Note impact = told(u, NoteKind.IMPACT, 25, "20");
            if (changeFirst) {
                write(change);
                write(impact);
            } else {
                write(impact);
                write(change);
            }
            assertThat(about(u)).as("change first: %s", changeFirst).containsExactly("IMPACT 25 false 20");
            write(told(u, NoteKind.CHANGE, 1, "30"));
            assertThat(about(u)).as("a later change keeps the 영향확인's count").containsExactly("IMPACT 25 false 30");
            write(told(u, NoteKind.IMPACT, 24, "30"));
            assertThat(about(u)).containsExactly("IMPACT 24 false 30");
            new TransactionTemplate(txManager).executeWithoutResult(s -> inbox.recountImpact(u.id(), p, Map.of(screen, 0)));
            assertThat(about(u)).as("확인 of the last flag reads it").containsExactly("IMPACT 24 true 30");
            write(told(u, NoteKind.CHANGE, 1, "40"));
            assertThat(about(u)).as("a change after it is a note of its own").containsExactly("IMPACT 24 true 30", "CHANGE 1 false 40");
        }
        UserPrincipal u = person(Role.DEV);
        write(told(u, NoteKind.IMPACT, 2, "20"));
        clock.advance(Duration.ofSeconds(1));
        write(new Note(u.id(), p, NoteKind.CHANGE, screen, admin.id(), 1, clock.instant(), Map.of("reset", true)));
        assertThat(about(u)).as("a 다시 확인 asks something else").containsExactly("IMPACT 2 false 20", "CHANGE 1 false -");
    }

    @Test
    void pagesAreFiftyNewestFirstUntilTheLast() {
        UserPrincipal u = person(Role.DEV);
        Instant from = clock.instant();
        mentions(u, 120, from);
        TestSession s = session(u);

        List<JsonNode> all = new ArrayList<>();
        List<Integer> sizes = new ArrayList<>();
        String next = null;
        do {
            JsonNode page = s.get("/api/projects/" + p + "/notifications" + (next == null ? "" : "?before=" + next)).json();
            assertThat(page.path("unread").asInt()).isEqualTo(120);
            sizes.add(page.path("items").size());
            all.addAll(list(page.path("items")));
            next = page.path("next").isNull() ? null : page.path("next").asString();
        } while (next != null);

        assertThat(sizes).containsExactly(50, 50, 20);
        List<Instant> ats = all.stream().map(n -> Instant.parse(n.path("at").asString())).toList();
        assertThat(ats).isEqualTo(IntStream.range(0, 120).mapToObj(i -> from.plusSeconds(119 - i)).toList());
        JsonNode newest = all.getFirst();
        assertThat(newest.path("kind").asString()).isEqualTo("MENTION");
        assertThat(newest.path("summary").asString()).isEqualTo(admin.displayName() + "님이 언급했습니다");
        assertThat(newest.path("opens").asString()).isEqualTo("comments");
        assertThat(newest.path("item").path("id").asLong()).isEqualTo(screen);
        assertThat(newest.path("read").asBoolean()).isFalse();
        assertThat(s.get("/api/projects/" + p + "/notifications?before=nonsense").status()).isEqualTo(400);
    }

    @Test
    void readingOneOrAllTellsEverySocketOfTheUser_andNoOneReadsAnothersNotes() {
        UserPrincipal u = person(Role.DEV);
        UserPrincipal other = person(Role.DEV);
        mentions(u, 3, clock.instant());
        TestSession s = session(u);
        long newest = s.get("/api/projects/" + p + "/notifications").json().path("items").get(0).path("id").asLong();

        assertThat(session(other).post("/api/notifications/" + newest + "/read", Map.of()).status()).isEqualTo(404);
        try (TestWs one = s.ws(); TestWs two = s.ws()) {
            for (TestWs ws : List.of(one, two)) {
                ws.send(Map.of("t", "hello", "build", "dev"));
                ws.poll("hello", WAIT);
            }
            assertThat(s.post("/api/notifications/" + newest + "/read", Map.of()).status()).isEqualTo(204);
            for (TestWs ws : List.of(one, two)) assertThat(ws.poll("inbox", WAIT).path("unread").asInt()).isEqualTo(2);
            assertThat(s.post("/api/notifications/" + newest + "/read", Map.of()).status()).as("already read").isEqualTo(204);
            assertThat(unread(s)).isEqualTo(2);
            assertThat(s.get("/api/projects/" + p + "/notifications").json().path("items").get(0).path("read").asBoolean()).isTrue();

            assertThat(s.post("/api/projects/" + p + "/notifications/read-all", Map.of()).status()).isEqualTo(204);
            for (TestWs ws : List.of(one, two)) assertThat(ws.poll("inbox", WAIT).path("unread").asInt()).isZero();
        }
        assertThat(unread(s)).isZero();
    }

    @Test
    void aPushAfterANoteIsWrittenCarriesTheNewestNote_aPushAfterReadingCarriesNone() {
        UserPrincipal u = person(Role.DEV);
        TestSession s = session(u);
        try (TestWs ws = s.ws()) {
            ws.send(Map.of("t", "hello", "build", "dev"));
            ws.poll("hello", WAIT);
            mentions(u, 2, clock.instant());
            JsonNode push = ws.poll("inbox", WAIT);
            assertThat(push.path("unread").asInt()).isEqualTo(2);
            JsonNode note = push.path("note");
            assertThat(note.path("summary").asString()).isEqualTo(admin.displayName() + "님이 언급했습니다");
            assertThat(note.path("item").path("id").asLong()).isEqualTo(screen);
            assertThat(note.path("opens").asString()).isEqualTo("comments");
            assertThat(note.path("id").asLong()).isEqualTo(s.get("/api/projects/" + p + "/notifications").json().path("items").get(0).path("id").asLong());

            assertThat(s.post("/api/projects/" + p + "/notifications/read-all", Map.of()).status()).isEqualTo(204);
            JsonNode read = ws.poll("inbox", WAIT);
            assertThat(read.path("unread").asInt()).isZero();
            assertThat(read.has("note")).isFalse();
        }
    }

    @Test
    void thePurgeDeletesOnlyNotificationsReadMoreThanNinetyDaysAgo() {
        UserPrincipal u = person(Role.DEV);
        mentions(u, 3, clock.instant().minus(Duration.ofDays(200)));
        List<Long> ids = jdbc.sql("select id from notification where user_id = ? order by id").param(u.id()).query(Long.class).list();
        Instant now = clock.instant();
        jdbc.sql("update notification set read_at = ? where id = ?").param(java.sql.Timestamp.from(now.minus(Duration.ofDays(91)))).param(ids.get(0)).update();
        jdbc.sql("update notification set read_at = ? where id = ?").param(java.sql.Timestamp.from(now.minus(Duration.ofDays(89)))).param(ids.get(1)).update();

        inbox.purge();
        assertThat(jdbc.sql("select id from notification where user_id = ? order by id").param(u.id()).query(Long.class).list())
                .as("read 89 days ago, and unread however old, stay").containsExactly(ids.get(1), ids.get(2));
    }

    @Test
    void toConfirmListsTheOpenRoundsThatWaitForMyAnswer() {
        UserPrincipal ba = person(Role.BA);
        projects.assignBiz(ba.id(), Set.of(jdbc.sql("select id from biz where project_id = ? and code = 'MG'").param(p).query(Long.class).single()));
        directory.invalidate(ba.id());
        ba = directory.principal(ba.id());
        UserPrincipal biz1 = person(Role.BUSINESS);
        UserPrincipal biz2 = person(Role.BUSINESS);
        long h1 = create(biz1, ItemType.BIZ_REQ, "현업 1");
        long h2 = create(biz2, ItemType.BIZ_REQ, "현업 2");
        long open = create(ba, ItemType.BA_REQ, "둘에게 묻는 BA");
        long closed = create(ba, ItemType.BA_REQ, "끝난 BA");
        long later = create(ba, ItemType.BA_REQ, "나중 BA");
        for (long h : List.of(h1, h2)) links.add(admin, LinkType.REFINES, h, open, Map.of());
        links.add(admin, LinkType.REFINES, h1, closed, Map.of());
        links.add(admin, LinkType.REFINES, h2, later, Map.of());
        act(ba, open, Action.REQUEST_CONFIRM);
        act(ba, closed, Action.REQUEST_CONFIRM);
        act(ba, later, Action.REQUEST_CONFIRM);
        act(biz1, open, Action.CONFIRM);
        act(biz1, closed, Action.CONFIRM);

        assertThat(list(session(biz1).get("/api/projects/" + p + "/todo").json().path("confirm"))).as("biz1 answered both").isEmpty();
        List<JsonNode> waiting = list(session(biz2).get("/api/projects/" + p + "/todo").json().path("confirm"));
        assertThat(waiting).extracting(w -> w.path("item").path("id").asLong()).as("newest request first").containsExactly(later, open);
        assertThat(waiting.getFirst().path("requestedBy").path("id").asLong()).isEqualTo(ba.id());
        Set<String> keys = new HashSet<>();
        waiting.getFirst().properties().forEach(e -> keys.add(e.getKey()));
        assertThat(keys).contains("item", "requestedBy", "requestedAt");
    }

    private void act(UserPrincipal u, long id, Action a) {
        clock.advance(Duration.ofSeconds(1));
        String status = jdbc.sql("select status from item where id = ?").param(id).query(String.class).single();
        workflow.act(u, id, a, null, status, null);
    }

    @Test
    void anUnknownNotificationIs404() {
        TestResponse r = session(person(Role.DEV)).post("/api/notifications/" + Long.MAX_VALUE + "/read", Map.of());
        assertThat(r.status()).isEqualTo(404);
    }
}
