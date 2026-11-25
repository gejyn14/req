package req.inbox;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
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

/** Whoever is made an item's owner by someone else is told so: an ASSIGNED note naming the item and who assigned it. */
class AssignedNoteTest extends IntegrationTest {

    @Autowired List<LaneHandler> lanes;
    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired Inbox inbox;
    @Autowired ApplicationContext context;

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

    private String code(long id) {
        return jdbc.sql("select code from item where id = ?").param(id).query(String.class).single();
    }

    @Test
    void aCreateWithAnOwnerTellsTheOwner_inTheSentenceTheBellShows() {
        long program = create(ba, Map.of("owner", dev.login()));
        drain();

        assertThat(notes(dev)).containsExactly(List.of("ASSIGNED", program, ba.id()));
        NotificationView v = inbox.page(dev, p, null).items().getFirst();
        assertThat(v.summary()).isEqualTo(code(program) + " 담당자로 지정됨 · " + ba.displayName());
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
}
