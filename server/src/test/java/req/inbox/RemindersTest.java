package req.inbox;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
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
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/** 다시 알림: a 확인요청 or 영향확인 left waiting is told again in the bell, once every N days, one unread row. */
class RemindersTest extends IntegrationTest {

    @Autowired List<LaneHandler> lanes;
    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired WorkflowService workflow;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired Inbox inbox;
    @Autowired Reminders reminders;
    @Autowired ImpactService impact;
    @Autowired ApplicationContext context;

    private UserPrincipal admin;
    private UserPrincipal ba;
    private UserPrincipal dev;
    private UserPrincipal biz1;
    private long p;
    private long req;
    private long screen;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("R" + UUID.randomUUID().toString().substring(0, 8), "다시 알림", null);
        long mg = projects.createBiz(p, "MG", "증거금").id();
        ba = person(Role.BA, mg);
        dev = person(Role.DEV, mg);
        biz1 = person(Role.BUSINESS);
        long biz = create(biz1, ItemType.BIZ_REQ, "현업 요구사항", Map.of());
        req = create(ba, ItemType.BA_REQ, "BA 요구사항", Map.of());
        links.add(admin, LinkType.REFINES, biz, req, Map.of());
        screen = create(admin, ItemType.SCREEN, "화면", Map.of("owner", dev.id()));
        links.add(admin, LinkType.REQ_ITEM, req, screen, Map.of());
        drain();
    }

    private UserPrincipal person(Role role, Long... biz) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        if (biz.length > 0) projects.assignBiz(id, Set.of(biz));
        directory.invalidate(id);
        return directory.principal(id);
    }

    private long create(UserPrincipal u, ItemType type, String name, Map<String, Object> more) {
        Map<String, Object> values = new java.util.HashMap<>(Map.of("name", name, "biz", "MG"));
        if (type.hasWorkflow()) values.put("fields.content", name + "의 내용");
        values.putAll(more);
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    private void askForConfirm() {
        act(ba, Action.REQUEST_CONFIRM);
        drain();
    }

    private void act(UserPrincipal u, Action a) {
        clock.advance(Duration.ofSeconds(1));
        String status = jdbc.sql("select status from item where id = ?").param(req).query(String.class).single();
        workflow.act(u, req, a, null, status, null);
    }

    private void raiseImpact() {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(new FieldEdit(req, "name", "고친 이름")), List.of(), List.of(), List.of()))
                .rejected()).isEmpty();
        drain();
    }

    /**
     * One run of the job, and how many reminders of this test's project it wrote (the job covers every project, and the
     * tests of this class share a database).
     */
    private int sent() {
        reminders.run();
        return jdbc.sql("select count(*) from notification where kind like '%\\_REMINDER' and project_id = ? and updated_at = ?")
                .param(p).param(java.sql.Timestamp.from(clock.instant())).query(Integer.class).single();
    }

    private void days(int n) {
        clock.advance(Duration.ofDays(n));
    }

    /** The user's reminder rows of the kind: {count, read}. */
    private List<List<Object>> rows(UserPrincipal u, String kind) {
        return jdbc.sql("select count, read_at is not null from notification where user_id = ? and kind = ? and project_id = ? order by id")
                .param(u.id()).param(kind).param(p).query((rs, n) -> List.<Object>of(rs.getInt(1), rs.getBoolean(2))).list();
    }

    @Test
    void aRecipientWhoHasNotAnsweredIsToldOnTheThirdDay_andNotBefore() {
        askForConfirm();
        days(2);
        assertThat(sent()).isZero();
        assertThat(rows(biz1, "CONFIRM_REMINDER")).isEmpty();
        days(1);
        reminders.run();
        assertThat(rows(biz1, "CONFIRM_REMINDER")).containsExactly(List.of(3, false));
        assertThat(inbox.page(biz1, p, null).items().getFirst().summary()).isEqualTo("확인요청 3일째 (" + items.get(req).code() + ")");
        assertThat(rows(ba, "CONFIRM_REMINDER")).as("never the one who asked").isEmpty();
    }

    @Test
    void runningTwiceTheSameDayOrOnTwoNodesWritesOneReminder() throws Exception {
        askForConfirm();
        days(3);
        assertThat(sent()).isEqualTo(1);
        clock.advance(Duration.ofSeconds(1));
        assertThat(sent()).as("a second run the same day").isZero();
        assertThat(rows(biz1, "CONFIRM_REMINDER")).hasSize(1);

        days(3);
        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            Callable<Integer> run = reminders::run;
            var both = List.of(pool.submit(run), pool.submit(run));
            for (var f : both) f.get();
        }
        assertThat(jdbc.sql("select count(*) from notification where kind = 'CONFIRM_REMINDER' and user_id = ? and project_id = ?")
                .param(biz1.id()).param(p).query(Integer.class).single()).as("two nodes at once: one row").isEqualTo(1);
        assertThat(rows(biz1, "CONFIRM_REMINDER")).as("replaced, not stacked").containsExactly(List.of(6, false));
    }

    @Test
    void aNewReminderReplacesTheUnreadOneAndAReadOneStartsAnotherAfterNDays() {
        askForConfirm();
        days(3);
        reminders.run();
        days(1);
        assertThat(sent()).as("told on day 3, next on day 6").isZero();
        days(2);
        assertThat(sent()).isEqualTo(1);
        assertThat(rows(biz1, "CONFIRM_REMINDER")).containsExactly(List.of(6, false));
        inbox.read(biz1, jdbc.sql("select id from notification where user_id = ? and kind = 'CONFIRM_REMINDER'").param(biz1.id()).query(Long.class).single());
        days(3);
        assertThat(sent()).isEqualTo(1);
        assertThat(rows(biz1, "CONFIRM_REMINDER")).containsExactly(List.of(6, true), List.of(9, false));
    }

    @Test
    void answeringTheRequestReadsTheReminderAtOnce() {
        askForConfirm();
        days(3);
        reminders.run();
        act(biz1, Action.CONFIRM);
        drain();
        assertThat(rows(biz1, "CONFIRM_REMINDER")).containsExactly(List.of(3, true));
        days(3);
        assertThat(sent()).as("nothing waits any more").isZero();
    }

    @Test
    void anUnreadReminderOfARoundThatEndedWithoutTheUsersAnswerIsRead() {
        askForConfirm();
        days(3);
        reminders.run();
        jdbc.sql("update confirm_round set outcome = 'CANCELLED', closed_at = now() where item_id = ?").param(req).update();
        reminders.run();
        assertThat(rows(biz1, "CONFIRM_REMINDER")).containsExactly(List.of(3, true));
    }

    @Test
    void anOwnerOfAnItemWithAnUnconfirmedImpactIsToldOnTheThirdDay_andConfirmingReadsIt() {
        raiseImpact();
        days(3);
        assertThat(sent()).isEqualTo(1);
        assertThat(rows(dev, "IMPACT_REMINDER")).containsExactly(List.of(3, false));
        assertThat(inbox.page(dev, p, null).items().getFirst().summary()).isEqualTo("영향확인 3일째 (" + items.get(screen).code() + ")");
        impact.acknowledge(dev, screen);
        assertThat(rows(dev, "IMPACT_REMINDER")).containsExactly(List.of(3, true));
        days(3);
        assertThat(sent()).isZero();
    }

    @Test
    void onlyTheAdminSetsTheDays_andOnlyFromZeroToNinety() {
        String url = "/api/admin/projects/" + p + "/remind-days";
        assertThat(admin().put(url, Map.of("days", 7)).status()).isEqualTo(200);
        assertThat(projects.projects().stream().filter(v -> v.id() == p).findFirst().orElseThrow().remindDays()).isEqualTo(7);
        assertThat(admin().put(url, Map.of("days", 91)).status()).isEqualTo(400);
        assertThat(admin().put(url, Map.of("days", -1)).status()).isEqualTo(400);
        assertThat(user(Role.BA).put(url, Map.of("days", 5)).status()).isEqualTo(403);
    }

    @Test
    void theProjectSetsTheDays_andZeroTurnsItOff() {
        askForConfirm();
        raiseImpact();
        projects.setRemindDays(p, 5);
        days(3);
        assertThat(sent()).isZero();
        days(2);
        assertThat(sent()).isEqualTo(2);
        assertThat(rows(biz1, "CONFIRM_REMINDER")).containsExactly(List.of(5, false));
        projects.setRemindDays(p, 0);
        days(10);
        assertThat(sent()).isZero();
        assertThat(projects.projects().stream().filter(v -> v.id() == p).findFirst().orElseThrow().remindDays()).isZero();
    }
}
