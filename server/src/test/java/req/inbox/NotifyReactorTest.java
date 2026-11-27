package req.inbox;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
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
import req.comment.CommentService;
import req.flow.Action;
import req.flow.WorkflowService;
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
import tools.jackson.core.type.TypeReference;

/**
 * P5, P5b and P3a: who each change tells, drained the way the lanes run (FLOW, IMPACT and NOTIFY with their real
 * reactions), read back from the notification rows.
 */
class NotifyReactorTest extends IntegrationTest {

    @Autowired List<LaneHandler> lanes;
    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired CommentService comments;
    @Autowired WorkflowService workflow;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired Inbox inbox;
    @Autowired ApplicationContext context;

    private UserPrincipal admin;
    private UserPrincipal ba;
    private UserPrincipal dev;
    private UserPrincipal biz1;
    private UserPrincipal biz2;
    private long p;

    /** One notification row as the tests compare them. */
    record N(String kind, long item, long actor, int count, Map<String, Object> detail) {}

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("N" + UUID.randomUUID().toString().substring(0, 8), "알림", null);
        long mg = projects.createBiz(p, "MG", "증거금").id();
        ba = person(Role.BA, mg);
        dev = person(Role.DEV, mg);
        biz1 = person(Role.BUSINESS);
        biz2 = person(Role.BUSINESS);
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

    private long create(UserPrincipal u, ItemType type, String name) {
        return create(u, type, name, Map.of());
    }

    private void edit(UserPrincipal u, long id, String field, Object value) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of())).rejected())
                .isEmpty();
    }

    private void rename(UserPrincipal u, long id) {
        edit(u, id, "name", "고친 이름 " + UUID.randomUUID().toString().substring(0, 6));
    }

    private void act(UserPrincipal u, long id, Action a) {
        clock.advance(Duration.ofSeconds(1));
        String status = jdbc.sql("select status from item where id = ?").param(id).query(String.class).single();
        workflow.act(u, id, a, a.needsText() ? "이유" : null, status, null);
    }

    private static String mention(UserPrincipal u) {
        return "@[" + u.displayName() + "](user:" + u.id() + ")";
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    /** The user's notifications in this test's project, oldest first. */
    private List<N> notes(UserPrincipal u) {
        return jdbc.sql("select kind, item_id, actor_id, count, detail::text from notification where user_id = ? and project_id = ? order by id")
                .param(u.id()).param(p)
                .query((rs, n) -> new N(rs.getString(1), rs.getLong(2), rs.getLong(3), rs.getInt(4),
                        jsonMapper.readValue(rs.getString(5), new TypeReference<Map<String, Object>>() {})))
                .list();
    }

    private static N note(String kind, long item, UserPrincipal actor, int count, Map<String, Object> detail) {
        return new N(kind, item, actor.id(), count, detail);
    }

    private long refinedBa(UserPrincipal bizAuthor) {
        long biz = create(bizAuthor, ItemType.BIZ_REQ, "현업 요구사항");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        links.add(admin, LinkType.REFINES, biz, req, Map.of());
        return req;
    }

    // ---- what the bell says

    private String newest(UserPrincipal u) {
        return inbox.page(u, p, null).items().getFirst().summary();
    }

    private String code(long id) {
        return items.get(id).code();
    }

    @Test
    void theBellSaysWhoDidWhat_aMentionCarriesTheCommentsFirstLine_andAnAnsweredRequestIsRead() {
        long screen = create(ba, ItemType.SCREEN, "화면");
        comments.create(dev, screen, null, "  " + mention(biz1) + "님, 조회 버튼 위치를 #[" + code(screen) + "](item:" + screen + ") 처럼 바꿔도 될까요?\n둘째 줄");
        drain();
        assertThat(newest(biz1)).isEqualTo(dev.displayName() + "님이 언급했습니다: @" + biz1.displayName() + "님, 조회 버튼 위치를 #" + code(screen)
                + " 처럼 바꿔도 될까요?");
        comments.create(dev, screen, null, mention(biz1) + " " + "가".repeat(100));
        drain();
        assertThat(newest(biz1)).as("a long line is cut").isEqualTo(dev.displayName() + "님이 언급했습니다: @" + biz1.displayName() + " "
                + "가".repeat(59 - biz1.displayName().length() - 2) + "…");

        long h = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        act(biz1, h, Action.SUBMIT);
        act(ba, h, Action.START_ANALYSIS);
        drain();
        assertThat(newest(biz1)).isEqualTo(ba.displayName() + "님이 " + code(h) + " 분석을 시작했습니다");

        long req = refinedBa(biz1);
        act(ba, req, Action.REQUEST_CONFIRM);
        drain();
        assertThat(newest(biz1)).isEqualTo(ba.displayName() + "님이 확인을 요청했습니다");
        int before = inbox.unread(biz1, p);
        act(biz1, req, Action.CONFIRM);
        drain();
        assertThat(jdbc.sql("select read_at is not null from notification where user_id = ? and item_id = ? and kind = 'CONFIRM_REQUEST'")
                .param(biz1.id()).param(req).query(Boolean.class).list()).containsExactly(true);
        assertThat(inbox.unread(biz1, p)).isEqualTo(before - 1);
    }

    // ---- who each kind reaches

    @Test
    void aContentChangeTellsTheItemsOwnerAndCreatorAndTheRequirementsItRefinesButNeverTheActor() {
        long biz = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항", Map.of("owner", dev.id()));
        links.add(admin, LinkType.REFINES, biz, req, Map.of());
        long screen = create(admin, ItemType.SCREEN, "화면");
        links.add(admin, LinkType.REQ_ITEM, req, screen, Map.of());
        drain();

        rename(ba, req);
        drain();
        assertThat(notes(biz1)).as("the author of the 현업 요구사항 it refines").containsExactly(note("CHANGE", req, ba, 1, Map.of()));
        assertThat(notes(dev)).as("its owner").containsExactly(note("ASSIGNED", req, ba, 1, Map.of()), note("CHANGE", req, ba, 1, Map.of()));
        assertThat(notes(ba)).as("its creator made the change").isEmpty();
        assertThat(notes(admin)).as("the screen's maker, its owner (F15), is linked by REQ_ITEM, not REFINES: 영향확인, no CHANGE")
                .containsExactly(note("IMPACT", req, ba, 1, Map.of()));
    }

    @Test
    void aStatusChangeTellsTheLinkedUsersWhereItWentFromAndTo_anAutomaticOneAsItsCausesActor() {
        long biz = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        long first = create(ba, ItemType.BA_REQ, "BA 1");
        links.add(admin, LinkType.REFINES, biz, first, Map.of());
        drain();

        act(biz1, biz, Action.SUBMIT);
        drain();
        assertThat(notes(ba)).containsExactly(note("STATUS", biz, biz1, 1, Map.of("from", "작성중", "to", "제출")));
        assertThat(notes(biz1)).isEmpty();

        clock.advance(Duration.ofSeconds(1));
        long second = create(ba, ItemType.BA_REQ, "BA 2");
        links.add(admin, LinkType.REFINES, biz, second, Map.of()); // 제출 → 분석중 by FLOW, as admin's reaction
        drain();
        assertThat(notes(biz1)).containsExactly(note("STATUS", biz, admin, 1, Map.of("from", "제출", "to", "분석중")));
        assertThat(notes(ba)).as("still unread: the same row, counted twice, newest actor")
                .containsExactly(note("STATUS", biz, admin, 2, Map.of("from", "제출", "to", "분석중")));
    }

    @Test
    void aMentionTellsTheMentionedAndAReplyTellsTheThreadsPeople() {
        long screen = create(ba, ItemType.SCREEN, "화면");
        drain();

        long thread = comments.create(dev, screen, null, "봐 주세요 " + mention(biz1)).id();
        drain();
        List<N> mentioned = notes(biz1);
        assertThat(mentioned).extracting(N::kind, N::item, N::actor).containsExactly(org.assertj.core.groups.Tuple.tuple("MENTION", screen, dev.id()));
        assertThat(mentioned.getFirst().detail()).containsEntry("threadId", (int) thread);
        assertThat(notes(ba)).as("who wrote the item hears of a new thread on it").extracting(N::kind).containsExactly("COMMENT");

        clock.advance(Duration.ofSeconds(1));
        comments.reply(biz2, thread, "답합니다");
        drain();
        assertThat(notes(dev)).extracting(N::kind).as("who started the thread").containsExactly("REPLY");
        assertThat(notes(biz1)).as("mentioned, but neither started nor wrote in it").hasSize(1);
        assertThat(notes(biz2)).isEmpty();

        clock.advance(Duration.ofSeconds(1));
        comments.reply(dev, thread, "다시 " + mention(biz2) + " " + mention(dev));
        drain();
        assertThat(notes(biz2)).extracting(N::kind).as("one note per (user, item): MENTION before REPLY").containsExactly("MENTION");
        assertThat(notes(dev)).extracting(N::kind).as("never the actor, even mentioned").containsExactly("REPLY");
    }

    @Test
    void aNewThreadWithoutMentionTellsTheItemsAuthorAndOwner_neverItsWriter() {
        long req = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        long screen = create(admin, ItemType.SCREEN, "화면", Map.of("owner", dev.id()));
        drain();
        jdbc.sql("update notification set read_at = now() where project_id = ?").param(p).update();

        long asked = comments.create(ba, req, null, "조회 기간은 몇 개월인가요?").id();
        long onScreen = comments.create(ba, screen, "name", "이름을 바꿀까요?").id();
        drain();
        assertThat(notes(biz1)).filteredOn(n -> n.kind().equals("COMMENT"))
                .containsExactly(note("COMMENT", req, ba, 1, Map.of("threadId", (int) asked, "commentId", commentOf(asked))));
        assertThat(notes(dev)).filteredOn(n -> n.kind().equals("COMMENT")).extracting(N::item).as("the owner").containsExactly(screen);
        assertThat(notes(admin)).filteredOn(n -> n.kind().equals("COMMENT")).extracting(N::item).as("the author").containsExactly(screen);
        assertThat(notes(ba)).as("never who wrote it").isEmpty();
        assertThat(onScreen).isPositive();

        clock.advance(Duration.ofSeconds(1));
        comments.reply(biz1, asked, "3개월입니다");
        drain();
        assertThat(notes(biz1)).filteredOn(n -> n.kind().equals("COMMENT")).as("a reply is no new thread").hasSize(1);
    }

    private int commentOf(long thread) {
        return jdbc.sql("select min(id)::int from comment where thread_id = ?").param(thread).query(Integer.class).single();
    }

    @Test
    void anEditTellsOnlyTheUsersItAdded() {
        long screen = create(ba, ItemType.SCREEN, "화면");
        long comment = comments.create(dev, screen, null, "봐 주세요 " + mention(biz1)).comments().getFirst().id();
        drain();
        assertThat(notes(biz1)).hasSize(1);

        clock.advance(Duration.ofSeconds(1));
        comments.edit(dev, comment, "봐 주세요 " + mention(biz1) + " " + mention(biz2));
        drain();
        assertThat(notes(biz1)).as("already mentioned").hasSize(1);
        assertThat(notes(biz2)).extracting(N::kind).containsExactly("MENTION");
    }

    @Test
    void aConfirmRequestTellsTheRecipientsInsteadOfTheStatus_andTheAnswerTellsTheRequester() {
        long req = refinedBa(biz1);
        drain();

        act(ba, req, Action.REQUEST_CONFIRM);
        drain();
        List<N> asked = notes(biz1);
        assertThat(asked).extracting(N::kind, N::item, N::actor).containsExactly(org.assertj.core.groups.Tuple.tuple("CONFIRM_REQUEST", req, ba.id()));

        act(biz1, req, Action.CONFIRM);
        drain();
        List<N> answered = notes(ba);
        assertThat(answered).extracting(N::kind, N::item, N::actor).containsExactly(org.assertj.core.groups.Tuple.tuple("CONFIRM_RESULT", req, biz1.id()));
        assertThat(answered.getFirst().detail()).containsEntry("confirmed", true).containsEntry("closed", true);
        assertThat(notes(biz1)).as("the answer's own status change is the actor's").hasSize(1);
    }

    @Test
    void undoingA확인TellsTheBaWhoAskedForIt_inOneAlertSayingWhoUndidWhat() {
        long req = refinedBa(biz1);
        long other = create(biz2, ItemType.BIZ_REQ, "현업 2");
        links.add(admin, LinkType.REFINES, other, req, Map.of());
        act(ba, req, Action.REQUEST_CONFIRM);
        act(biz1, req, Action.CONFIRM);
        drain();
        int before = notes(ba).size();

        act(biz1, req, Action.UNCONFIRM);
        drain();
        List<N> told = notes(ba).subList(before, notes(ba).size());
        assertThat(told).extracting(N::kind, N::item, N::actor).as("the round is still open: no status changed")
                .containsExactly(org.assertj.core.groups.Tuple.tuple("CONFIRM_RESULT", req, biz1.id()));
        assertThat(newest(ba)).isEqualTo(biz1.displayName() + "님이 " + code(req) + " 확인을 취소했습니다");

        act(biz1, req, Action.CONFIRM);
        act(biz2, req, Action.CONFIRM);
        drain();
        before = notes(ba).size();
        act(biz2, req, Action.UNCONFIRM);
        drain();
        assertThat(notes(ba).subList(before, notes(ba).size())).extracting(N::kind, N::actor)
                .as("확인완료 went back to 확인요청: still one alert, not a status one beside it")
                .containsExactly(org.assertj.core.groups.Tuple.tuple("CONFIRM_RESULT", biz2.id()));
        assertThat(newest(ba)).isEqualTo(biz2.displayName() + "님이 " + code(req) + " 확인을 취소했습니다");
    }

    @Test
    void undoingA확인ThatTakesA현업요구사항BackTo분석중StillSendsTheBaOneAlert() {
        long biz = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        edit(admin, biz, "owner", ba.id());
        act(biz1, biz, Action.SUBMIT);
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        links.add(ba, LinkType.REFINES, biz, req, Map.of());
        drain();
        act(ba, req, Action.REQUEST_CONFIRM);
        act(biz1, req, Action.CONFIRM);
        drain();
        drain();
        assertThat(statusOf(biz)).isEqualTo("반영완료");
        jdbc.sql("update notification set read_at = now() where project_id = ?").param(p).update();
        int before = notes(ba).size();
        int beforeAuthor = notes(biz1).size();

        act(biz1, req, Action.UNCONFIRM);
        drain();
        drain();
        assertThat(statusOf(req)).isEqualTo("확인요청");
        assertThat(statusOf(biz)).as("the 현업 요구사항 follows its BA 요구사항 back").isEqualTo("분석중");
        assertThat(notes(ba).subList(before, notes(ba).size())).extracting(N::kind, N::item)
                .as("the BA hears of the 확인 taken back, not of the 현업 요구사항 that followed it as well")
                .containsExactly(org.assertj.core.groups.Tuple.tuple("CONFIRM_RESULT", req));
        assertThat(notes(biz1)).as("who took it back is told nothing").hasSize(beforeAuthor);

        act(biz1, req, Action.CONFIRM);
        drain();
        drain();
        long other = create(biz2, ItemType.BIZ_REQ, "현업 2");
        act(biz2, other, Action.SUBMIT);
        links.add(ba, LinkType.REFINES, other, req, Map.of());
        drain();
        drain();
        jdbc.sql("update notification set read_at = now() where project_id = ?").param(p).update();
        before = notes(biz2).size();
        act(biz1, req, Action.UNCONFIRM);
        drain();
        drain();
        assertThat(notes(biz2).subList(before, notes(biz2).size())).extracting(N::kind, N::item)
                .as("a 현업 whose 요구사항 another's undo moved hears of it")
                .contains(org.assertj.core.groups.Tuple.tuple("STATUS", other));
    }

    private String statusOf(long id) {
        return jdbc.sql("select status from item where id = ?").param(id).query(String.class).single();
    }

    @Test
    void aContentChangeDuringTheRoundTellsWhoHadAnsweredThatTheirConfirmationWasReset() {
        long req = refinedBa(biz1);
        long other = create(biz2, ItemType.BIZ_REQ, "현업 2");
        links.add(admin, LinkType.REFINES, other, req, Map.of());
        act(ba, req, Action.REQUEST_CONFIRM);
        act(biz1, req, Action.CONFIRM);
        drain();
        jdbc.sql("update notification set read_at = now() where project_id = ?").param(p).update();

        rename(ba, req);
        drain();
        assertThat(notes(biz1).getLast()).extracting(N::kind, N::detail).containsExactly("CHANGE", Map.of("reset", true));
        assertThat(notes(biz2).getLast()).as("had not answered: a plain change").extracting(N::kind, N::detail).containsExactly("CHANGE", Map.of());
    }

    // ---- P5b

    @Test
    void aChildsChangeTellsItsParentsLinkedUsers() {
        long table = create(admin, ItemType.TABLE, "테이블", Map.of("owner", dev.id()));
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.TABLE_COLUMN, table, null, Map.of("name", "컬럼"))), List.of(),
                List.of(), List.of(), List.of()));
        long column = r.createdIds().getFirst();
        drain();

        rename(ba, column);
        drain();
        assertThat(notes(dev)).containsExactly(note("ASSIGNED", table, admin, 1, Map.of()), note("CHANGE", table, ba, 1, Map.of("childId", Math.toIntExact(column))));
        NotificationView v = inbox.page(dev, p, null).items().getFirst();
        String tableCode = jdbc.sql("select code from item where id = ?").param(table).query(String.class).single();
        String columnCode = jdbc.sql("select code from item where id = ?").param(column).query(String.class).single();
        assertThat(v.summary()).isEqualTo(ba.displayName() + "님이 " + tableCode + " 내용을 바꿨습니다");
        assertThat(v.changes()).as("D1: what changed names the child").startsWith(columnCode + " 이름: 컬럼 → 고친 이름 ");
        assertThat(v.opens()).as("what changed is in its 변경 이력").isEqualTo("history");

        rename(admin, column);
        drain();
        NotificationView twice = inbox.page(dev, p, null).items().getFirst();
        assertThat(twice.summary()).isEqualTo(admin.displayName() + "님이 " + tableCode + " 내용을 바꿨습니다 (2건)");
        assertThat(twice.changes()).as("one field twice: from the first value to the last").startsWith(columnCode + " 이름: 컬럼 → 고친 이름 ")
                .doesNotContain(", ");
    }

    @Test
    void aDeleteIsAChange() {
        long screen = create(admin, ItemType.SCREEN, "화면", Map.of("owner", dev.id()));
        drain();

        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(), List.of(screen), List.of(), List.of())).rejected()).isEmpty();
        drain();
        assertThat(notes(dev)).containsExactly(note("ASSIGNED", screen, admin, 1, Map.of()), note("CHANGE", screen, ba, 1, Map.of("deleted", true)));
        assertThat(notes(admin)).containsExactly(note("CHANGE", screen, ba, 1, Map.of("deleted", true)));
    }

    // ---- coalescing, imports, deactivated users

    @Test
    void whileUnreadOneRowCountsTheChangesWithTheNewestActor_afterReadANewRowStarts() {
        long screen = create(admin, ItemType.SCREEN, "화면", Map.of("owner", dev.id()));
        drain();

        rename(ba, screen);
        drain();
        rename(admin, screen);
        rename(ba, screen);
        drain();
        N assigned = note("ASSIGNED", screen, admin, 1, Map.of());
        assertThat(notes(dev)).containsExactly(assigned, note("CHANGE", screen, ba, 3, Map.of()));

        long id = jdbc.sql("select id from notification where user_id = ? and project_id = ? and kind = 'CHANGE'").param(dev.id()).param(p)
                .query(Long.class).single();
        inbox.read(dev, id);
        rename(admin, screen);
        drain();
        assertThat(notes(dev)).containsExactly(assigned, note("CHANGE", screen, ba, 3, Map.of()), note("CHANGE", screen, admin, 1, Map.of()));
    }

    /** The detail's auto-save writes after each 1 s pause: one person's edits to one field within 10 minutes are one edit. */
    @Test
    void twentyAutoSavesOfOneFieldWithinTenMinutesAreOneHistoryRowAndOneNote_theNextWindowIsAnother() {
        long biz = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항");
        links.add(admin, LinkType.REFINES, biz, req, Map.of());
        drain();

        for (int i = 1; i <= 20; i++) {
            edit(ba, req, "fields.content", "고친 내용 " + i);
            drain();
        }
        List<Map<String, Object>> rows = jdbc.sql("select op, field, old_value::text as old, new_value::text as new from item_history where item_id = ? and field is distinct from 'link.REFINES' order by id")
                .param(req).query().listOfRows();
        assertThat(rows).extracting(r -> r.get("op")).containsExactly("CREATE", "UPDATE");
        assertThat((String) rows.get(1).get("old")).as("the value before the first save").contains("BA 요구사항의 내용");
        assertThat((String) rows.get(1).get("new")).as("the last save's value").contains("고친 내용 20");
        assertThat(notes(biz1)).containsExactly(note("CHANGE", req, ba, 1, Map.of()));

        clock.advance(Duration.ofMinutes(10));
        edit(ba, req, "fields.content", "다음 날 고친 내용");
        drain();
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and field = 'fields.content'").param(req).query(Long.class).single())
                .as("ten minutes on, a new edit").isEqualTo(2);
        assertThat(notes(biz1)).containsExactly(note("CHANGE", req, ba, 2, Map.of()));

        edit(admin, req, "fields.content", "관리자가 고친 내용");
        edit(ba, req, "fields.content", "BA가 다시 고친 내용");
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and field = 'fields.content'").param(req).query(Long.class).single())
                .as("someone else's edit between ends it").isEqualTo(4);
    }

    @Test
    void twoCommitsAreTwoEventsHoweverOnePassBatchesThem() {
        long screen = create(ba, ItemType.SCREEN, "화면");
        drain();

        comments.create(dev, screen, null, "하나 " + mention(biz1));
        clock.advance(Duration.ofSeconds(1));
        comments.create(dev, screen, null, "둘 " + mention(biz1));
        drain();
        assertThat(notes(biz1)).extracting(N::kind).containsExactly("MENTION", "MENTION");
    }

    @Test
    void anImportTellsNobody() {
        long biz = create(biz1, ItemType.BIZ_REQ, "현업 요구사항");
        long req = create(ba, ItemType.BA_REQ, "BA 요구사항", Map.of("owner", dev.id()));
        links.add(admin, LinkType.REFINES, biz, req, Map.of());
        drain();

        clock.advance(Duration.ofSeconds(1));
        items.applyImport(admin, p, new Batch(List.of(), List.of(new FieldEdit(req, "name", "가져온 이름")), List.of(), List.of(), List.of()));
        drain();
        assertThat(notes(biz1)).isEmpty();
        assertThat(notes(dev)).as("only its assignment, from before").containsExactly(note("ASSIGNED", req, ba, 1, Map.of()));
        assertThat(notes(ba)).isEmpty();
    }

    @Test
    void aDeactivatedUserGetsNothing() {
        long screen = create(ba, ItemType.SCREEN, "화면", Map.of("owner", dev.id()));
        drain();
        assertThat(admin().patch("/api/admin/users/" + dev.id(), Map.of("active", false)).status()).isEqualTo(200);

        rename(admin, screen);
        comments.create(admin, screen, null, mention(dev));
        drain();
        assertThat(notes(dev)).as("only its assignment, from before").extracting(N::kind).containsExactly("ASSIGNED");
        assertThat(notes(ba)).as("the creator still hears of it").extracting(N::kind).containsExactlyInAnyOrder("COMMENT", "CHANGE");
    }

    /** W2a, D1: a thread's note and the item's change are two things to read; one in the same moment hides neither. */
    @Test
    void aCommentArrivingWithAnEditHidesNoChangeNote() {
        long screen = create(ba, ItemType.SCREEN, "화면", Map.of("owner", dev.id()));
        drain();

        rename(admin, screen);
        comments.create(admin, screen, null, "이름을 바꿨습니다");
        drain();
        assertThat(notes(dev)).extracting(N::kind).containsExactlyInAnyOrder("ASSIGNED", "COMMENT", "CHANGE");
    }
}
