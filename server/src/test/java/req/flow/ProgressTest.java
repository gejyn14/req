package req.flow;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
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
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.link.LinkView;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * 진행 of a 현업 요구사항 as its writer reads it (F14): who its 담당 BA is in each case, and the facts the 진행 줄 is told
 * from.
 */
class ProgressTest extends IntegrationTest {

    @Autowired WorkflowService workflow;
    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired List<LaneHandler> lanes;
    @Autowired ApplicationContext context;

    private UserPrincipal admin;
    private UserPrincipal ba1;
    private UserPrincipal ba2;
    private UserPrincipal biz;
    private long p;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("K" + UUID.randomUUID().toString().substring(0, 8), "진행", null);
        long pg = projects.createBiz(p, "PG", "진행 업무").id();
        ba1 = person(Role.BA, pg);
        ba2 = person(Role.BA, pg);
        biz = person(Role.BUSINESS, pg);
        drain();
    }

    private UserPrincipal person(Role role, Long... bizIds) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        if (bizIds.length > 0) projects.assignBiz(id, Set.of(bizIds));
        directory.invalidate(id);
        return directory.principal(id);
    }

    private long create(UserPrincipal u, ItemType type) {
        clock.advance(Duration.ofSeconds(1));
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(type, null, null, Map.of("name", type.label() + " " + UUID.randomUUID(),
                "biz", "PG", "fields.content", "요구 내용"))), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void act(UserPrincipal u, long id, Action a, String text) {
        clock.advance(Duration.ofSeconds(1));
        workflow.act(u, id, a, text, items.get(id).status(), null);
        drain();
    }

    private void act(UserPrincipal u, long id, Action a) {
        act(u, id, a, null);
    }

    private LinkView refines(UserPrincipal u, long bizReq, long baReq) {
        clock.advance(Duration.ofSeconds(1));
        LinkView l = links.add(u, LinkType.REFINES, bizReq, baReq, Map.of());
        drain();
        return l;
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    private Progress progress(long id) {
        return workflow.view(biz, id).progress();
    }

    private Long analyst(long id) {
        Progress.Analyst a = progress(id).analyst();
        return a == null ? null : a.user().id();
    }

    /** A 현업 요구사항 the 현업 wrote and submitted. */
    private long submitted() {
        long req = create(biz, ItemType.BIZ_REQ);
        act(biz, req, Action.SUBMIT);
        return req;
    }

    // ---- 담당 BA

    @Test
    void theBaWhoStartsItsAnalysisIsItsAnalyst_fromThatDay() {
        long req = submitted();
        Instant submittedAt = clock.instant().minusSeconds(1);
        assertThat(progress(req).analyst()).as("nobody has it yet").isNull();
        act(ba1, req, Action.START_ANALYSIS);
        Instant startedAt = clock.instant().minusSeconds(1);

        Progress pr = progress(req);
        assertThat(pr.status()).isEqualTo("분석중");
        assertThat(pr.submittedAt()).isEqualTo(submittedAt);
        assertThat(pr.analyst().user().id()).isEqualTo(ba1.id());
        assertThat(pr.analyst().user().name()).isEqualTo(ba1.displayName());
        assertThat(pr.analyst().since()).isEqualTo(startedAt);
    }

    @Test
    void aBaWhoLinksABaRequirementToItWhileSubmittedStartsItsAnalysis() {
        long req = submitted();
        long ba = create(ba2, ItemType.BA_REQ);
        refines(ba2, req, ba);
        drain();
        assertThat(progress(req).status()).isEqualTo("분석중");
        assertThat(analyst(req)).isEqualTo(ba2.id());
        assertThat(progress(req).analyst().since()).isNotNull();
    }

    @Test
    void movedByAnAdmin_itIsTheOwnerOfTheEarliestLinkedBaRequirement_ofTwoBas() {
        long req = submitted();
        act(admin, req, Action.START_ANALYSIS);
        assertThat(progress(req).analyst()).as("an admin is not its BA, and nothing is linked yet").isNull();
        long first = create(ba1, ItemType.BA_REQ);
        long second = create(ba2, ItemType.BA_REQ);
        LinkView earliest = refines(admin, req, first);
        refines(admin, req, second);

        Progress pr = progress(req);
        assertThat(pr.analyst().user().id()).isEqualTo(ba1.id());
        assertThat(pr.analyst().since()).as("not who started its 분석, so no day").isNull();

        links.remove(admin, earliest.id());
        drain();
        assertThat(analyst(req)).as("the earliest still linked").isEqualTo(ba2.id());
    }

    @Test
    void importedAt분석중_itIsTheOwnerOfTheEarliestLinkedBaRequirementThatHasOne() {
        long req = create(biz, ItemType.BIZ_REQ);
        jdbc.sql("update item set status = '분석중' where id = ?").param(req).update();
        long unowned = create(ba1, ItemType.BA_REQ);
        jdbc.sql("update item set owner_ids = '{}' where id = ?").param(unowned).update();
        long owned = create(ba2, ItemType.BA_REQ);
        refines(admin, req, unowned);
        refines(admin, req, owned);

        Progress pr = progress(req);
        assertThat(pr.submittedAt()).as("its 제출 was never recorded").isNull();
        assertThat(pr.analyst().user().id()).isEqualTo(ba2.id());
        assertThat(pr.analyst().since()).isNull();
    }

    @Test
    void linkedToBaRequirementsOfTwoBas_theOneWhoStartedItsAnalysisHasIt() {
        long req = submitted();
        act(ba2, req, Action.START_ANALYSIS);
        refines(ba1, req, create(ba1, ItemType.BA_REQ));
        refines(ba2, req, create(ba2, ItemType.BA_REQ));
        assertThat(analyst(req)).isEqualTo(ba2.id());
    }

    @Test
    void rejectedAndResubmitted_theBaWhoStartsItAgainHasIt() {
        long req = submitted();
        act(ba1, req, Action.START_ANALYSIS);
        act(ba1, req, Action.REJECT, "근거 자료가 없습니다");
        act(biz, req, Action.RESUBMIT);
        assertThat(analyst(req)).as("the BA from before, waited on to start again").isEqualTo(ba1.id());
        act(ba2, req, Action.START_ANALYSIS);
        assertThat(analyst(req)).isEqualTo(ba2.id());
    }

    @Test
    void aBaMadeIts담당자OnItHasIt_its현업WriterAs담당자DoesNot() {
        long req = submitted();
        act(ba1, req, Action.START_ANALYSIS);
        clock.advance(Duration.ofSeconds(1));
        items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(req, "owner", biz.id())), List.of(), List.of(), List.of()));
        assertThat(analyst(req)).as("the 현업 is not its BA").isEqualTo(ba1.id());
        assertThat(progress(req).analyst().since()).isNotNull();

        clock.advance(Duration.ofSeconds(1));
        items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(req, "owner", ba2.id())), List.of(), List.of(), List.of()));
        assertThat(analyst(req)).as("the 담당자 the list shows").isEqualTo(ba2.id());
        assertThat(progress(req).analyst().since()).as("ba2 did not start it").isNull();
    }

    // ---- the facts of the 진행 줄

    @Test
    void itCountsItsLiveBaRequirementsByStatus_andSaysWhenItWasReflected() {
        long req = submitted();
        act(ba1, req, Action.START_ANALYSIS);
        long asked = create(ba1, ItemType.BA_REQ);
        long writing = create(ba1, ItemType.BA_REQ);
        long gone = create(ba1, ItemType.BA_REQ);
        for (long ba : List.of(asked, writing, gone)) refines(ba1, req, ba);
        clock.advance(Duration.ofSeconds(1));
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(gone), List.of(), List.of()));
        act(ba1, asked, Action.REQUEST_CONFIRM);
        assertThat(progress(req).ba()).containsExactlyInAnyOrder(new Progress.BaCount("확인요청", 1), new Progress.BaCount("작성중", 1));

        act(biz, asked, Action.CONFIRM);
        act(ba1, writing, Action.REQUEST_CONFIRM);
        act(biz, writing, Action.CONFIRM);
        Progress pr = progress(req);
        assertThat(pr.status()).isEqualTo("반영완료");
        assertThat(pr.ba()).containsExactly(new Progress.BaCount("확인완료", 2));
        assertThat(pr.statusAt()).isNotNull().isAfter(pr.analyst().since());
    }

    @Test
    void itChangesWhenItOrABaRequirementOfItChanges() {
        long req = submitted();
        act(ba1, req, Action.START_ANALYSIS);
        long ba = create(ba1, ItemType.BA_REQ);
        refines(ba1, req, ba);
        Instant before = progress(req).changedAt();
        clock.advance(Duration.ofMinutes(5));
        items.apply(ba1, p, new Batch(List.of(), List.of(new FieldEdit(ba, "name", "고친 이름")), List.of(), List.of(), List.of()));
        assertThat(progress(req).changedAt()).isAfter(before).isEqualTo(clock.instant());
    }

    @Test
    void aBaRequirementHasNoProgress() {
        assertThat(workflow.view(ba1, create(ba1, ItemType.BA_REQ)).progress()).isNull();
    }
}
