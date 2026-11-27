package req.change;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.comment.CommentView;
import req.comment.ThreadView;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.item.StatusWrite;
import req.link.LinkService;
import req.link.LinkView;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/** What each writer queues, for which lanes, and that a retried try queues it once. */
class ChangeLogTest extends IntegrationTest {

    @Autowired ChangeLog changeLog;
    @Autowired ChangeQueueRepository queue;
    @Autowired PlatformTransactionManager txManager;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired ItemService items;
    @Autowired DataSource dataSource;
    @Autowired LinkService links;
    @Autowired CommentService comments;

    private UserPrincipal admin;
    private long p;
    private Instant now;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "변경 기록", null);
        now = clock.instant().truncatedTo(ChronoUnit.MILLIS);
        clock.set(now);
    }

    private static Batch creates(NewItem... n) {
        return new Batch(List.of(n), List.of(), List.of(), List.of(), List.of());
    }

    private static Batch edits(FieldEdit... e) {
        return new Batch(List.of(), List.of(e), List.of(), List.of(), List.of());
    }

    private long create(ItemType type, Long parentId, String name) {
        BatchResult r = items.apply(admin, p, creates(new NewItem(type, parentId, null, Map.of("name", name))));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    /** Drains the whole queue; what each lane took for this test's project. */
    private Map<Lane, List<Change>> drained() {
        RecordingLanes lanes = new RecordingLanes(queue, changeLog, txManager, clock, false);
        lanes.reactor.drainNow();
        Map<Lane, List<Change>> out = new java.util.EnumMap<>(Lane.class);
        lanes.changesOf(p).forEach((l, c) -> out.put(l, bare(c)));
        return Map.copyOf(out);
    }

    /** The changes without what they did, which {@link req.impact.ChangeSummaryTest} reads. */
    private static List<Change> bare(List<Change> changes) {
        return changes.stream().map(c -> switch (c) {
            case Change.Content x -> new Change.Content(x.itemId(), x.type(), x.parentId(), x.continued(), null);
            case Change.Deleted x -> new Change.Deleted(x.itemId(), x.type(), x.parentId());
            default -> c;
        }).toList();
    }

    private Map<Lane, List<Queued>> drainedRows() {
        RecordingLanes lanes = new RecordingLanes(queue, changeLog, txManager, clock, false);
        lanes.reactor.drainNow();
        return Map.of(Lane.FLOW, lanes.flow.of(p), Lane.IMPACT, lanes.impact.of(p), Lane.NOTIFY, lanes.notifies.of(p));
    }

    private static Map<Lane, List<Change>> lanes(List<Change> flow, List<Change> impact, List<Change> notify) {
        return Map.of(Lane.FLOW, flow, Lane.IMPACT, impact, Lane.NOTIFY, notify);
    }

    @Test
    void aNameEditQueuesContentForImpactAndNotify() {
        long screen = create(ItemType.SCREEN, null, "화면");
        long io = create(ItemType.SCREEN_IO, screen, "항목");
        long ba = create(ItemType.BA_REQ, null, "BA 요구사항");
        assertThat(drained()).as("creates queue nothing").isEqualTo(lanes(List.of(), List.of(), List.of()));

        items.apply(admin, p, edits(new FieldEdit(screen, "name", "새 화면"), new FieldEdit(screen, "fields.menu_path", "메뉴>새"),
                new FieldEdit(io, "name", "새 항목"), new FieldEdit(ba, "fields.content", "고친 내용")));

        Map<Lane, List<Queued>> rows = drainedRows();
        Change s = new Change.Content(screen, ItemType.SCREEN, null), i = new Change.Content(io, ItemType.SCREEN_IO, screen),
                b = new Change.Content(ba, ItemType.BA_REQ, null);
        assertThat(rows.get(Lane.IMPACT)).singleElement().satisfies(q -> {
            assertThat(bare(q.changes())).as("one Content per item").containsExactly(s, i, b);
            assertThat(((Change.Content) q.changes().getFirst()).summary().text()).as("what it did")
                    .isEqualTo("이름: 화면 → 새 화면, 메뉴 경로: 없음 → 메뉴>새");
            assertThat(q.cause()).isEqualTo(new Cause(admin.id(), Origin.USER, now));
        });
        assertThat(rows.get(Lane.NOTIFY)).singleElement().satisfies(q -> assertThat(bare(q.changes())).containsExactly(s, i, b));
        assertThat(rows.get(Lane.FLOW)).singleElement().satisfies(q -> assertThat(bare(q.changes())).containsExactly(b));
    }

    @Test
    void placementEditsAndMovesQueueNothing() {
        long screen = create(ItemType.SCREEN, null, "화면");
        long other = create(ItemType.SCREEN, null, "다른 화면");
        drained();
        items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(screen, "owner", admin.id()), new FieldEdit(screen, "origin", "신규")),
                List.of(), List.of(), List.of(new req.item.Move(screen, other))));
        assertThat(drained()).isEqualTo(lanes(List.of(), List.of(), List.of()));
    }

    @Test
    void aStatusEditOrAFlowWriteQueuesStatus() {
        long screen = create(ItemType.SCREEN, null, "화면");
        long ba = create(ItemType.BA_REQ, null, "BA 요구사항");
        drained();

        items.apply(admin, p, edits(new FieldEdit(screen, "status", "검토중")));
        new TransactionTemplate(txManager).executeWithoutResult(t ->
                items.applyFlow(Cause.user(admin, now), p, List.of(new StatusWrite(ba, "확인완료", "AUTO:ALL_CONFIRMED")), List.of()));

        Change s = new Change.Status(screen, ItemType.SCREEN, "작성중", "검토중"), b = new Change.Status(ba, ItemType.BA_REQ, "작성중", "확인완료", "AUTO:ALL_CONFIRMED");
        assertThat(drained()).isEqualTo(lanes(List.of(b), List.of(), List.of(s, b)));
    }

    @Test
    void deletesAndRestoresQueueEveryItemTheyTouch() {
        long screen = create(ItemType.SCREEN, null, "화면");
        long io = create(ItemType.SCREEN_IO, screen, "항목");
        long ba = create(ItemType.BA_REQ, null, "BA 요구사항");
        drained();

        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(screen, ba), List.of(), List.of()));
        Change ds = new Change.Deleted(screen, ItemType.SCREEN, null), di = new Change.Deleted(io, ItemType.SCREEN_IO, screen),
                db = new Change.Deleted(ba, ItemType.BA_REQ, null);
        assertThat(drained()).isEqualTo(lanes(List.of(db), List.of(ds, di, db), List.of(ds, di, db)));

        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(screen, ba), List.of()));
        assertThat(drained()).as("a restore goes to FLOW for a BA 요구사항 only")
                .isEqualTo(lanes(List.of(new Change.Restored(ba, ItemType.BA_REQ)), List.of(), List.of()));
    }

    @Test
    void anImportQueuesNothingForImpactOrNotify() {
        long screen = create(ItemType.SCREEN, null, "화면");
        long ba = create(ItemType.BA_REQ, null, "BA 요구사항");
        drained();

        items.applyImport(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, Map.of("name", "가져온 화면"))),
                List.of(new FieldEdit(screen, "name", "가져온 이름"), new FieldEdit(screen, "status", "검토중"),
                        new FieldEdit(ba, "name", "가져온 BA")),
                List.of(), List.of(), List.of()));

        Map<Lane, List<Queued>> rows = drainedRows();
        assertThat(rows.get(Lane.IMPACT)).isEmpty();
        assertThat(rows.get(Lane.NOTIFY)).isEmpty();
        assertThat(rows.get(Lane.FLOW)).singleElement().satisfies(q -> {
            assertThat(q.changes()).containsExactly(new Change.Content(ba, ItemType.BA_REQ, null));
            assertThat(q.cause()).isEqualTo(new Cause(admin.id(), Origin.IMPORT, now));
        });
    }

    @Test
    void aLargeBatchQueuesOneStatementOfRowsOfAtMost500Changes() {
        List<NewItem> c = new ArrayList<>();
        for (int i = 0; i < 1_201; i++) c.add(new NewItem(ItemType.SCREEN, null, null, Map.of("name", "화면 " + i)));
        List<Long> ids = items.applyImport(admin, p, creates(c.toArray(NewItem[]::new))).createdIds();
        List<FieldEdit> e = new ArrayList<>();
        for (long id : ids) e.add(new FieldEdit(id, "name", "새 " + id));
        items.apply(admin, p, new Batch(List.of(), e, List.of(), List.of(), List.of()));

        Map<Lane, List<Queued>> rows = drainedRows();
        for (Lane l : List.of(Lane.IMPACT, Lane.NOTIFY)) {
            assertThat(rows.get(l)).extracting(q -> q.changes().size()).containsExactly(500, 500, 201);
            assertThat(rows.get(l).stream().flatMap(q -> q.changes().stream()).map(ch -> ((Change.Content) ch).itemId()).toList())
                    .containsExactlyElementsOf(ids);
        }
    }

    /**
     * The queue's table is locked while a client batch runs (an exclusive lock, held for a second), so each try waits at
     * the change_queue insert, times out, rolls back everything it wrote and runs again. The try that commits leaves one
     * set of rows: one name change, one history row, one row per lane.
     */
    @Test
    void aTryRolledBackByTheLockTimeoutRetryLeavesExactlyOneSet() throws Exception {
        long screen = create(ItemType.SCREEN, null, "화면");
        drained();

        CountDownLatch locked = new CountDownLatch(1);
        CompletableFuture<Void> holder = CompletableFuture.runAsync(() -> {
            try (Connection c = dataSource.getConnection()) {
                c.setAutoCommit(false);
                c.createStatement().execute("lock table change_queue in exclusive mode");
                locked.countDown();
                Thread.sleep(1_000);
                c.commit();
            } catch (Exception ex) {
                throw new IllegalStateException(ex);
            }
        });
        assertThat(locked.await(10, TimeUnit.SECONDS)).isTrue();
        CompletableFuture<BatchResult> batch = CompletableFuture.supplyAsync(() -> items.apply(admin, p, edits(new FieldEdit(screen, "name", "한 번"))));
        boolean waitedAtTheQueue = false;
        while (!batch.isDone()) {
            waitedAtTheQueue |= jdbc.sql("select count(*) > 0 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' "
                    + "and query like '%insert into change_queue%'").query(Boolean.class).single();
            Thread.sleep(5);
        }
        holder.get(10, TimeUnit.SECONDS);
        BatchResult r = batch.get();

        assertThat(waitedAtTheQueue).as("a try reached the queue's insert and waited there").isTrue();
        assertThat(r.rejected()).isEmpty();
        assertThat(r.changed()).singleElement().satisfies(d -> assertThat(d.version()).isEqualTo(2));
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and op = 'UPDATE'").param(screen).query(Long.class).single())
                .isEqualTo(1);
        Change content = new Change.Content(screen, ItemType.SCREEN, null);
        Map<Lane, List<Queued>> rows = drainedRows();
        assertThat(rows.get(Lane.IMPACT)).singleElement().satisfies(q -> assertThat(bare(q.changes())).containsExactly(content));
        assertThat(rows.get(Lane.NOTIFY)).singleElement().satisfies(q -> assertThat(bare(q.changes())).containsExactly(content));
        assertThat(rows.get(Lane.FLOW)).isEmpty();
    }

    /** P2 reacts to REFINES links coming and going; no rule reads link attributes or other link types. */
    @Test
    void aLinkQueuesItsChangeForTheLanesThatReactToIt() {
        long biz = create(ItemType.BIZ_REQ, null, "현업 요구사항");
        long ba = create(ItemType.BA_REQ, null, "BA 요구사항");
        long program = create(ItemType.PROGRAM, null, "프로그램");
        long table = create(ItemType.TABLE, null, "테이블");
        drained();

        LinkView refines = links.add(admin, LinkType.REFINES, biz, ba, Map.of());
        LinkView uses = links.add(admin, LinkType.USES, program, table, Map.of("crud", "R"));
        links.updateAttrs(admin, uses.id(), Map.of("crud", "CRUD"));
        links.remove(admin, uses.id());
        assertThat(drained()).as("D1: a USES link coming, changing and going is told as a change of the 프로그램, raising no 영향확인")
                .isEqualTo(lanes(
                        List.of(new Change.Linked(LinkType.REFINES, biz, ba, Change.LinkKind.ADDED)),
                        List.of(),
                        List.of(new Change.Linked(LinkType.USES, program, table, Change.LinkKind.ADDED),
                                new Change.Linked(LinkType.USES, program, table, Change.LinkKind.ATTRS),
                                new Change.Linked(LinkType.USES, program, table, Change.LinkKind.REMOVED))));

        links.remove(admin, refines.id());
        Map<Lane, List<Queued>> rows = drainedRows();
        assertThat(rows.get(Lane.FLOW)).singleElement().satisfies(q -> {
            assertThat(q.changes()).containsExactly(new Change.Linked(LinkType.REFINES, biz, ba, Change.LinkKind.REMOVED));
            assertThat(q.cause()).isEqualTo(new Cause(admin.id(), Origin.USER, now));
        });
    }

    /** P5: a reply, and a comment that mentions someone (an edit: someone it added), notify; deletes and resolving do not. */
    @Test
    void aCommentQueuesWhatNotifies() {
        long screen = create(ItemType.SCREEN, null, "화면");
        String login = uniqueLogin();
        createUser(login);
        long other = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        String mentionOther = "@[다른 사람](user:" + other + ")";
        String mentionAdmin = "@[관리자](user:" + admin.id() + ")";
        drained();

        ThreadView quiet = comments.create(admin, screen, null, "그냥 적어 둠");
        ThreadView asked = comments.create(admin, screen, "name", mentionOther + " 이름 확인 부탁");
        CommentView reply = comments.reply(admin, asked.id(), "답글");
        comments.edit(admin, reply.id(), "답글 " + mentionOther);
        comments.edit(admin, reply.id(), "답글 고침 " + mentionOther);
        comments.edit(admin, reply.id(), "답글 또 고침 " + mentionOther + " " + mentionAdmin);
        comments.delete(admin, quiet.comments().getFirst().id());
        comments.resolve(admin, asked.id());
        comments.reopen(admin, asked.id());

        long first = asked.comments().getFirst().id();
        assertThat(drained()).isEqualTo(lanes(List.of(), List.of(), List.of(
                new Change.Commented(screen, quiet.id(), quiet.comments().getFirst().id(), Change.CommentKind.THREAD, List.of(), false),
                new Change.Commented(screen, asked.id(), first, Change.CommentKind.THREAD, List.of(other), false),
                new Change.Commented(screen, asked.id(), reply.id(), Change.CommentKind.REPLY, List.of(), false),
                new Change.Commented(screen, asked.id(), reply.id(), Change.CommentKind.EDIT, List.of(other), false),
                new Change.Commented(screen, asked.id(), reply.id(), Change.CommentKind.EDIT, List.of(admin.id()), false))));
    }

    @Test
    void appendNeedsTheChangesTransaction() {
        assertThatThrownBy(() -> changeLog.append(p, Cause.user(admin, now), List.of(new Change.Content(1, ItemType.SCREEN, null))))
                .isInstanceOf(IllegalStateException.class);
    }
}
