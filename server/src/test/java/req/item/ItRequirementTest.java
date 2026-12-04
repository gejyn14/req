package req.item;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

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
import req.comment.CommentService;
import req.common.ApiException;
import req.flow.Action;
import req.flow.WorkflowService;
import req.link.LinkService;
import req.link.TraceService;
import req.meta.FieldType;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.template.FieldDef;
import req.template.TemplateService;

/**
 * IT 요건 (I1): a list of its own beside the 현업 and BA 요구사항. A BA or 개발자 of the 업무 writes one, and everyone else
 * reads it. Its statuses are 작성중, 검토중 and 확정, moved as a 산출물's are, and only a BA of its 업무 or ADMIN moves one
 * into or out of 확정. It never joins the 현업/BA flow.
 */
class ItRequirementTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired TraceService traces;
    @Autowired WorkflowService workflow;
    @Autowired CommentService comments;
    @Autowired TemplateService templates;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired List<LaneHandler> lanes;
    @Autowired ApplicationContext context;

    private UserPrincipal admin;
    private UserPrincipal ba;
    private UserPrincipal dev;
    private UserPrincipal otherBa;
    private UserPrincipal business;
    private UserPrincipal viewer;
    private long p;
    private long biz;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("T" + UUID.randomUUID().toString().substring(0, 8), "IT 요건", null);
        biz = projects.createBiz(p, "IT", "정보").id();
        long other = projects.createBiz(p, "OT", "다른 업무").id();
        ba = person(Role.BA, biz);
        dev = person(Role.DEV, biz);
        otherBa = person(Role.BA, other);
        business = person(Role.BUSINESS, biz);
        viewer = person(Role.VIEWER, biz);
        drain();
    }

    private UserPrincipal person(Role role, long bizId) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        projects.assignBiz(id, Set.of(bizId));
        directory.invalidate(id);
        return directory.principal(id);
    }

    private BatchResult create(UserPrincipal u, ItemType type, Map<String, Object> more) {
        Map<String, Object> values = new HashMap<>(Map.of("name", "응답 시간 2초 이내", "biz", biz));
        values.putAll(more);
        return items.apply(u, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
    }

    private long it(UserPrincipal u) {
        BatchResult r = create(u, ItemType.IT_REQ, Map.of());
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private long item(ItemType type, String name) {
        BatchResult r = create(admin, type, Map.of("name", name));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private BatchResult edit(UserPrincipal u, long id, String field, Object value) {
        clock.advance(Duration.ofSeconds(1));
        return items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of()));
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    private List<String> notes(UserPrincipal u, long itemId) {
        return jdbc.sql("select kind from notification where user_id = ? and project_id = ? and item_id = ? order by id").param(u.id()).param(p)
                .param(itemId).query(String.class).list();
    }

    @Test
    void aBaOrDeveloperOfTheBizWritesOneAndTheOtherRolesOnlyReadIt() {
        long byBa = it(ba);
        long byDev = it(dev);

        ItemDto made = items.get(byBa);
        assertThat(made.code()).startsWith("REQ-IT-");
        assertThat(made.status()).isEqualTo("작성중");
        assertThat(edit(dev, byBa, "name", "조회 응답 2초 이내").rejected()).isEmpty();
        assertThat(edit(ba, byDev, "fields.basis", "신원장 성능 원칙 3").rejected()).isEmpty();
        for (UserPrincipal u : List.of(business, viewer, otherBa)) {
            assertThat(create(u, ItemType.IT_REQ, Map.of()).rejected()).as(u.role() + " creates").extracting(Rejection::code).containsExactly("FORBIDDEN");
            assertThat(edit(u, byBa, "name", "바꾼 이름").rejected()).as(u.role() + " edits").extracting(Rejection::code).containsExactly("FORBIDDEN");
        }
        assertThat(items.get(byBa).name()).isEqualTo("조회 응답 2초 이내");
    }

    @Test
    void statusesMoveAsAPlainCellAndOnlyABaOfTheBizOrAdminMovesOneIntoOrOutOf확정() {
        long id = it(dev);
        String why = "확정은 그 업무의 BA나 관리자가 정합니다.";

        assertThat(edit(dev, id, "status", "검토중").rejected()).isEmpty();
        assertThat(edit(dev, id, "status", "확정").rejected()).extracting(Rejection::itemId, Rejection::field, Rejection::code, Rejection::message)
                .containsExactly(tuple(id, "status", "FORBIDDEN", why));
        assertThat(items.get(id).status()).isEqualTo("검토중");
        assertThat(edit(ba, id, "status", "확정").rejected()).isEmpty();
        assertThat(edit(dev, id, "status", "작성중").rejected()).extracting(Rejection::message).containsExactly(why);
        assertThat(items.get(id).status()).isEqualTo("확정");
        assertThat(edit(admin, id, "status", "검토중").rejected()).isEmpty();
        assertThat(edit(ba, id, "status", "보류").rejected()).extracting(Rejection::field).containsExactly("status");

        BatchResult madeConfirmed = create(dev, ItemType.IT_REQ, Map.of("status", "확정"));
        assertThat(madeConfirmed.rejected()).extracting(Rejection::field, Rejection::code, Rejection::message)
                .containsExactly(tuple("status", "FORBIDDEN", why));
        assertThat(items.get(madeConfirmed.createdIds().getFirst()).status()).as("created all the same, at 작성중").isEqualTo("작성중");
        assertThat(items.get(create(ba, ItemType.IT_REQ, Map.of("status", "확정")).createdIds().getFirst()).status()).isEqualTo("확정");
    }

    @Test
    void a확정ItRequirementIsChangedOnlyByABaOfItsBizOrAdmin() {
        long id = it(dev);
        long other = it(dev);
        assertThat(edit(ba, id, "status", "확정").rejected()).isEmpty();
        String why = "확정된 IT 요건은 그 업무의 BA나 관리자만 고칩니다.";

        assertThat(edit(dev, id, "name", "확정 뒤에 고친 이름").rejected()).extracting(Rejection::itemId, Rejection::field, Rejection::code, Rejection::message)
                .containsExactly(tuple(id, "name", "FORBIDDEN", why));
        assertThat(edit(dev, id, "fields.basis", "개발자가 고친 근거").rejected()).extracting(Rejection::message).containsExactly(why);
        assertThat(edit(dev, id, "owner", dev.id()).rejected()).extracting(Rejection::message).containsExactly(why);
        BatchResult deleted = items.apply(dev, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of()));
        assertThat(deleted.rejected()).extracting(Rejection::message).containsExactly(why);
        assertThat(items.get(id).name()).isEqualTo("응답 시간 2초 이내");
        assertThat(edit(dev, other, "name", "확정 전이라 고친 이름").rejected()).as("one not 확정 is the 개발자's as before").isEmpty();

        assertThat(edit(ba, id, "name", "BA가 고친 이름").rejected()).isEmpty();
        assertThat(edit(admin, id, "fields.basis", "관리자가 고친 근거").rejected()).isEmpty();
        assertThat(edit(otherBa, id, "name", "다른 업무 BA").rejected()).extracting(Rejection::code).containsExactly("FORBIDDEN");

        assertThat(edit(ba, id, "status", "검토중").rejected()).isEmpty();
        assertThat(edit(dev, id, "name", "다시 고친 이름").rejected()).as("out of 확정, open again").isEmpty();
    }

    @Test
    void theStatusesAreFixedAndNoTemplateEditsThem() {
        assertThat(templates.resolve(p, ItemType.IT_REQ, null).statuses()).containsExactly("작성중", "검토중", "확정");
        assertThat(templates.resolve(p, ItemType.IT_REQ, null).fields()).extracting(f -> f.key(), f -> f.label(), f -> f.required())
                .containsExactly(tuple("category", "분류", true), tuple("content", "내용", true), tuple("basis", "근거", false),
                        tuple("priority", "우선순위", false));
        assertThatThrownBy(() -> templates.setStatuses(admin, p, ItemType.IT_REQ, List.of("작성중", "승인")))
                .isInstanceOf(ApiException.class).hasMessage("IT 요건의 상태는 정해져 있어 바꿀 수 없습니다.");
    }

    @Test
    void a업무AddsAFieldOfItsOwnThatOnlyItsItRequirementsCarry() {
        FieldDef sla = templates.addBizField(ba, p, ItemType.IT_REQ, biz, "목표 응답 시간", FieldType.TEXT, Map.of(), false);
        assertThat(templates.resolve(p, ItemType.IT_REQ, biz).fields()).extracting(FieldDef::label).contains("분류", "목표 응답 시간");
        assertThat(templates.resolve(p, ItemType.IT_REQ, null).fields()).extracting(FieldDef::label).doesNotContain("목표 응답 시간");
        assertThatThrownBy(() -> templates.addBizField(otherBa, p, ItemType.IT_REQ, biz, "남의 칸", FieldType.TEXT, Map.of(), false))
                .isInstanceOf(ApiException.class);

        long id = it(dev);
        assertThat(edit(dev, id, "fields." + sla.key(), "2초").rejected()).isEmpty();
        assertThat(items.get(id).fields()).containsEntry(sla.key(), "2초");
    }

    @Test
    void itNeverEntersTheBizAndBaFlow() {
        long id = it(ba);
        long bizReq = item(ItemType.BIZ_REQ, "현업 요청");

        assertThat(workflow.view(ba, id).actions()).isEmpty();
        for (Action a : Action.values()) {
            assertThatThrownBy(() -> workflow.act(ba, id, a, "사유", null, null)).as(a.name()).isInstanceOf(ApiException.class);
        }
        assertThatThrownBy(() -> links.add(admin, LinkType.REFINES, bizReq, id, Map.of())).isInstanceOf(ApiException.class);

        assertThat(edit(ba, id, "status", "확정").rejected()).isEmpty();
        assertThat(edit(ba, id, "fields.content", "2초 안에 첫 화면").rejected()).isEmpty();
        drain();
        assertThat(items.get(id).status()).as("a content change leaves 확정 alone").isEqualTo("확정");
        assertThat(jdbc.sql("select count(*) from confirm_round where item_id = ?").param(id).query(Long.class).single()).isZero();
    }

    @Test
    void itLinksToThe산출물ThatCarryItToOneGoalAndToBaRequirements() {
        long id = it(ba);
        long pgm1 = item(ItemType.PROGRAM, "잔고 조회");
        long pgm2 = item(ItemType.PROGRAM, "거래 조회");
        long goal = item(ItemType.GOAL, "응답 빠른 원장");
        long goal2 = item(ItemType.GOAL, "다른 목표");
        long baReq = item(ItemType.BA_REQ, "잔고 조회 개선");

        links.add(dev, LinkType.REQ_ITEM, id, pgm1, Map.of());
        links.add(ba, LinkType.REQ_ITEM, id, pgm2, Map.of());
        links.add(ba, LinkType.GOAL_IT, goal, id, Map.of());
        links.add(ba, LinkType.IT_BA, id, baReq, Map.of());

        assertThatThrownBy(() -> links.add(ba, LinkType.GOAL_IT, goal2, id, Map.of())).as("one RFP 요구사항").isInstanceOf(ApiException.class);
        assertThatThrownBy(() -> links.add(ba, LinkType.REQ_ITEM, id, baReq, Map.of())).isInstanceOf(ApiException.class);
        assertThat(traces.reqLinked(List.of(pgm1, pgm2))).as("a 현행 산출물 an IT 요건 names reads 변경").containsExactlyInAnyOrder(pgm1, pgm2);
        assertThat(links.forItem(id).links()).extracting(l -> l.type()).containsExactlyInAnyOrder(LinkType.REQ_ITEM, LinkType.REQ_ITEM,
                LinkType.GOAL_IT, LinkType.IT_BA);
    }

    @Test
    void theBellTellsWhoIsAssignedOneAndWhoIsMentionedOnOne() {
        long id = it(ba);
        drain();

        assertThat(edit(ba, id, "owner", dev.id()).rejected()).isEmpty();
        drain();
        comments.create(ba, id, null, "@[" + dev.displayName() + "](user:" + dev.id() + ") 기준을 봐 주세요");
        drain();

        assertThat(notes(dev, id)).containsExactly("ASSIGNED", "MENTION");
    }
}
