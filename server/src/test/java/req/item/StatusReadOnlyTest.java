package req.item;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.Cause;
import req.common.ApiException;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * P1 (O1): no person's path writes the status of a 현업 or BA 요구사항. The grid's edit, paste, fill, clear and undo all
 * arrive as batch cells; 되돌리기 restores a history row. Each is refused per cell after the same-value skip, and the
 * rest of the batch is applied. Only {@link ItemService#applyFlow} writes it.
 */
class StatusReadOnlyTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired HistoryService history;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired PlatformTransactionManager txManager;

    private UserPrincipal admin;
    private long p;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("S" + UUID.randomUUID().toString().substring(0, 8), "상태", null);
    }

    private long create(ItemType type, String name) {
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, Map.of("name", name))), List.of(), List.of(),
                List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private BatchResult edit(FieldEdit... e) {
        return items.apply(admin, p, new Batch(List.of(), List.of(e), List.of(), List.of(), List.of()));
    }

    private String status(long id) {
        return items.get(id).status();
    }

    @Test
    void anEditPasteFillOrClearOfAWorkflowStatusIsRefusedCellByCell() {
        long biz = create(ItemType.BIZ_REQ, "현업");
        long ba = create(ItemType.BA_REQ, "BA");
        long ba2 = create(ItemType.BA_REQ, "BA 둘");
        long goal = create(ItemType.GOAL, "목표");

        // a paste or fill over three rows, a clear, and the name pasted with them
        BatchResult r = edit(new FieldEdit(biz, "status", "제출"), new FieldEdit(ba, "status", "확인완료"), new FieldEdit(ba2, "status", null),
                new FieldEdit(ba, "name", "BA 새 이름"), new FieldEdit(goal, "status", "완료"));

        assertThat(r.rejected()).extracting(Rejection::itemId, Rejection::field, Rejection::code, Rejection::message).containsExactly(
                tuple(biz, "status", "STATUS_READ_ONLY", "상태는 진행 버튼으로만 바꿀 수 있습니다."),
                tuple(ba, "status", "STATUS_READ_ONLY", "상태는 진행 버튼으로만 바꿀 수 있습니다."),
                tuple(ba2, "status", "STATUS_READ_ONLY", "상태는 진행 버튼으로만 바꿀 수 있습니다."));
        assertThat(List.of(status(biz), status(ba), status(ba2))).containsOnly("작성중");
        assertThat(items.get(ba).name()).isEqualTo("BA 새 이름");
        assertThat(status(goal)).as("the other types keep free statuses").isEqualTo("완료");
    }

    @Test
    void anUnchangedStatusIsNoChangeNotARefusal() {
        long ba = create(ItemType.BA_REQ, "BA");
        BatchResult r = edit(new FieldEdit(ba, "status", "작성중"));
        assertThat(r.rejected()).isEmpty();
        assertThat(r.changed()).isEmpty();
    }

    @Test
    void aRightIsCheckedBeforeTheWorkflowRule() {
        long ba = create(ItemType.BA_REQ, "BA");
        String login = uniqueLogin();
        createUser(login, Role.VIEWER);
        UserPrincipal viewer = directory.principal(jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single());
        BatchResult r = items.apply(viewer, p, new Batch(List.of(), List.of(new FieldEdit(ba, "status", "확인완료")), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).extracting(Rejection::code).containsExactly("FORBIDDEN");
    }

    @Test
    void aNewRequirementStartsAt작성중AndItsStatusCellIsRefused() {
        Map<String, Object> v = new HashMap<>(Map.of("name", "처음부터 제출", "status", "제출"));
        Map<String, Object> same = new HashMap<>(Map.of("name", "작성중으로", "status", "작성중"));
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.BIZ_REQ, null, null, v),
                new NewItem(ItemType.BA_REQ, null, null, same)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).extracting(Rejection::createIndex, Rejection::field, Rejection::code)
                .containsExactly(tuple(0, "status", "STATUS_READ_ONLY"));
        assertThat(r.createdIds()).doesNotContainNull();
        assertThat(status(r.createdIds().get(0))).isEqualTo("작성중");
        assertThat(status(r.createdIds().get(1))).isEqualTo("작성중");
    }

    @Test
    void undoingAFlowWriteIsRefusedToo() {
        long ba = create(ItemType.BA_REQ, "BA");
        Instant at = clock.instant();
        new TransactionTemplate(txManager).executeWithoutResult(t ->
                items.applyFlow(new Cause(admin.id(), req.change.Origin.USER, at), p, List.of(new StatusWrite(ba, "확인요청", "REQUEST_CONFIRM")),
                        List.of()));
        assertThat(status(ba)).isEqualTo("확인요청");
        HistoryEntry row = history.list(ba).stream().filter(h -> "status".equals(h.field())).reduce((a, b) -> b).orElseThrow();
        assertThat(row.cause()).isEqualTo("REQUEST_CONFIRM");

        // the client's undo sends the old value back; 되돌리기 restores the row
        assertThat(edit(new FieldEdit(ba, "status", "작성중")).rejected()).extracting(Rejection::code).containsExactly("STATUS_READ_ONLY");
        assertThat(history.restoreField(admin, row.id()).rejected()).extracting(Rejection::code).containsExactly("STATUS_READ_ONLY");
        assertThat(status(ba)).isEqualTo("확인요청");
    }

    @Test
    void applyFlowNeedsTheFlowsTransactionAndWritesStatusAlone() {
        long ba = create(ItemType.BA_REQ, "BA");
        Cause c = new Cause(admin.id(), req.change.Origin.USER, clock.instant());
        assertThatThrownBy(() -> items.applyFlow(c, p, List.of(new StatusWrite(ba, "확인요청", "X")), List.of()))
                .isInstanceOf(IllegalStateException.class);
        long screen = create(ItemType.SCREEN, "화면");
        long io = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN_IO, screen, null, Map.of("name", "IO"))), List.of(),
                List.of(), List.of(), List.of())).createdIds().getFirst();
        assertThatThrownBy(() -> new TransactionTemplate(txManager).executeWithoutResult(t ->
                items.applyFlow(c, p, List.of(new StatusWrite(io, "완료", "X")), List.of())))
                .as("a child has no status").isInstanceOf(IllegalStateException.class);
        assertThat(status(ba)).isEqualTo("작성중");
        long goal = create(ItemType.GOAL, "목표");
        new TransactionTemplate(txManager).executeWithoutResult(t ->
                items.applyFlow(c, p, List.of(new StatusWrite(goal, "완료", "AUTO:ROLLUP")), List.of()));
        assertThat(status(goal)).as("a roll-up's parent (req.flow.Rollup)").isEqualTo("완료");
    }

    @Test
    void eventRowsAreHistoryButNotAnItemsPast() {
        long ba = create(ItemType.BA_REQ, "BA");
        Instant before = clock.instant();
        clock.advance(java.time.Duration.ofSeconds(1));
        Cause c = new Cause(admin.id(), req.change.Origin.USER, clock.instant());
        List<HistoryEvent> events = new ArrayList<>();
        events.add(new HistoryEvent(ba, HistoryEvent.Kind.ROUND, null, Map.of("round", 1, "reason", "REQUEST", "recipients", List.of(7)),
                "REQUEST_CONFIRM"));
        new TransactionTemplate(txManager).executeWithoutResult(t ->
                items.applyFlow(c, p, List.of(new StatusWrite(ba, "확인요청", "REQUEST_CONFIRM")), events));

        List<HistoryEntry> rows = history.list(ba);
        HistoryEntry event = rows.stream().filter(h -> "EVENT".equals(h.op())).findFirst().orElseThrow();
        assertThat(event.field()).isEqualTo("round");
        assertThat(event.cause()).isEqualTo("REQUEST_CONFIRM");
        assertThat(event.newValue()).isInstanceOfSatisfying(Map.class, m -> {
            assertThat(m).containsOnlyKeys("round", "reason", "recipients");
            assertThat(m.get("reason")).isEqualTo("REQUEST");
        });
        assertThat(event.batchId()).isEqualTo(rows.getLast().batchId());
        assertThat(history.asOf(ba, before).status()).isEqualTo("작성중");
        assertThatThrownBy(() -> history.restoreField(admin, event.id()))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_REQUEST"));
    }
}
