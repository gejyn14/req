package req.inbox;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import java.util.stream.IntStream;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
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

/**
 * Whoever is made an item's owner by someone else is told so: an ASSIGNED note naming who assigned it, one per assigner
 * while unread, counting the items and naming the newest.
 */
@RecordApplicationEvents
class AssignedNoteTest extends IntegrationTest {

    @Autowired List<LaneHandler> lanes;
    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired Inbox inbox;
    @Autowired ApplicationContext context;
    @Autowired ApplicationEvents events;

    private UserPrincipal ba;
    private UserPrincipal dev;
    private UserPrincipal dev2;
    private long p;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        p = projects.createProject("A" + UUID.randomUUID().toString().substring(0, 8), "담당 지정", null);
        long biz = projects.createBiz(p, "AS", "지정").id();
        ba = person(Role.BA, biz);
        dev = person(Role.DEV, biz);
        dev2 = person(Role.DEV, biz);
        drain();
    }

    private UserPrincipal person(Role role, long biz) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        projects.assignBiz(id, Set.of(biz));
        return directory.principal(id);
    }

    private long create(UserPrincipal u, Map<String, Object> more) {
        Map<String, Object> values = new HashMap<>(Map.of("name", "프로그램", "biz", "AS"));
        values.putAll(more);
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(ItemType.PROGRAM, null, null, values)), List.of(), List.of(), List.of(),
                List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void edit(UserPrincipal u, long id, String field, Object value) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of())).rejected())
                .isEmpty();
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    /** (kind, item, actor) of the user's notifications in this project, oldest first. */
    private List<List<Object>> notes(UserPrincipal u) {
        return jdbc.sql("select kind, item_id, actor_id from notification where user_id = ? and project_id = ? order by id")
                .param(u.id()).param(p).query((rs, n) -> List.<Object>of(rs.getString(1), rs.getLong(2), rs.getLong(3))).list();
    }

    /** (kind, item, actor, count, unread) of the user's notifications in this project, oldest first. */
    private List<List<Object>> rows(UserPrincipal u) {
        return jdbc.sql("select kind, item_id, actor_id, count, read_at is null from notification where user_id = ? and project_id = ? order by id")
                .param(u.id()).param(p)
                .query((rs, n) -> List.<Object>of(rs.getString(1), rs.getLong(2), rs.getLong(3), rs.getInt(4), rs.getBoolean(5))).list();
    }

    private List<Long> createMany(UserPrincipal u, int n) {
        List<NewItem> news = IntStream.range(0, n).mapToObj(i -> new NewItem(ItemType.PROGRAM, null, null, Map.<String, Object>of("name", "프로그램 " + i, "biz", "AS")))
                .toList();
        BatchResult r = items.apply(u, p, new Batch(news, List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds();
    }

    private NotificationView view(UserPrincipal u, long actor) {
        long id = jdbc.sql("select id from notification where user_id = ? and project_id = ? and actor_id = ? and read_at is null")
                .param(u.id()).param(p).param(actor).query(Long.class).single();
        return inbox.page(u, p, null).items().stream().filter(v -> v.id() == id).findFirst().orElseThrow();
    }

    private String code(long id) {
        return jdbc.sql("select code from item where id = ?").param(id).query(String.class).single();
    }

    @Test
    void aCreateWithAnOwnerTellsTheOwner_inTheSentenceTheBellShows() {
        long program = create(ba, Map.of("owner", dev.login()));
        drain();

        assertThat(notes(dev)).containsExactly(List.of("ASSIGNED", program, ba.id()));
        NotificationView v = inbox.page(dev, p, null).items().getFirst();
        assertThat(v.summary()).isEqualTo(ba.displayName() + "님이 나를 " + code(program) + "의 담당자로 정했습니다");
        assertThat(v.opens()).isEqualTo("item");
    }

    @Test
    void changingTheOwnerTellsTheNewOwnerOnly_andNoOneIsToldOfTakingAnItemOrOfClearingTheOwner() {
        long program = create(ba, Map.of());
        drain();
        assertThat(notes(dev)).isEmpty();

        edit(ba, program, "owner", dev.login());
        drain();
        edit(ba, program, "owner", dev2.login());
        drain();
        assertThat(notes(dev)).containsExactly(List.of("ASSIGNED", program, ba.id()));
        assertThat(notes(dev2)).containsExactly(List.of("ASSIGNED", program, ba.id()));

        edit(dev2, program, "owner", dev.login());
        edit(dev, program, "owner", dev.login());
        edit(ba, program, "owner", ba.login());
        edit(ba, program, "owner", null);
        drain();
        assertThat(notes(dev)).as("dev2 gave it back").containsExactly(List.of("ASSIGNED", program, ba.id()), List.of("ASSIGNED", program, dev2.id()));
        assertThat(notes(ba)).as("taking an item tells nobody").isEmpty();
    }

    @Test
    void anOwnerSetTogetherWithARenameGetsTheAssignmentNotTheChange() {
        long program = create(ba, Map.of());
        drain();
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(new FieldEdit(program, "name", "새 이름"), new FieldEdit(program, "owner", dev.login())),
                List.of(), List.of(), List.of())).rejected()).isEmpty();
        drain();
        assertThat(notes(dev)).containsExactly(List.of("ASSIGNED", program, ba.id()));
    }

    @Test
    void assignmentsByOneAssignerWhileUnreadAreOneNoteThatCountsThem_eachAssignerHasTheirOwn_andAReadNoteIsNotAddedTo() {
        create(ba, Map.of("owner", dev.login()));
        drain();
        long second = create(ba, Map.of("owner", dev.login()));
        long other = create(dev2, Map.of("owner", dev.login()));
        drain();

        assertThat(rows(dev)).as("the newest item, the count, still unread")
                .containsExactly(List.of("ASSIGNED", second, ba.id(), 2, true), List.of("ASSIGNED", other, dev2.id(), 1, true));
        NotificationView many = view(dev, ba.id());
        assertThat(many.summary()).isEqualTo(ba.displayName() + "님이 나를 항목 2개의 담당자로 정했습니다");
        assertThat(many.opens()).as("the home's 내 담당 항목").isEqualTo("my-items");
        NotificationView one = view(dev, dev2.id());
        assertThat(one.summary()).isEqualTo(dev2.displayName() + "님이 나를 " + code(other) + "의 담당자로 정했습니다");
        assertThat(one.opens()).isEqualTo("item");

        inbox.readAll(dev, p);
        long third = create(ba, Map.of("owner", dev.login()));
        drain();
        assertThat(rows(dev)).as("read: a new note starts").containsExactly(List.of("ASSIGNED", second, ba.id(), 2, false),
                List.of("ASSIGNED", other, dev2.id(), 1, false), List.of("ASSIGNED", third, ba.id(), 1, true));
    }

    @Test
    void pastingThreeHundredOwnersGivesTheOwnerOneNoteAndOnePush() {
        List<Long> programs = createMany(ba, 300);
        drain();
        events.clear();

        clock.advance(Duration.ofSeconds(1));
        List<FieldEdit> owners = programs.stream().map(id -> new FieldEdit(id, "owner", dev.login())).toList();
        assertThat(items.apply(ba, p, new Batch(List.of(), owners, List.of(), List.of(), List.of())).rejected()).isEmpty();
        drain();

        assertThat(rows(dev)).hasSize(1);
        assertThat(rows(dev).getFirst()).element(3).isEqualTo(300);
        List<InboxChangedEvent> pushes = events.stream(InboxChangedEvent.class).filter(e -> e.unreadByUser().containsKey(dev.id())).toList();
        assertThat(pushes).hasSize(1);
        assertThat(pushes.getFirst().unreadByUser()).containsEntry(dev.id(), 1);
        assertThat(pushes.getFirst().newestByUser().get(dev.id()).summary()).isEqualTo(ba.displayName() + "님이 나를 항목 300개의 담당자로 정했습니다");
    }
}
