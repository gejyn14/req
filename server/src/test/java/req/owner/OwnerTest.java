package req.owner;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.search.SearchService;
import req.support.IntegrationTest;

/** 소속: who may have one, the numbers a 명세 gets under it, its history and search, and the owner page. */
class OwnerTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired LinkService links;
    @Autowired SearchService search;
    @Autowired OwnerService owners;
    @Autowired BizHomeService bizHome;

    private long p;
    private long biz;
    private UserPrincipal ba;
    private long screen;
    private long otherScreen;
    private long rule;

    @BeforeEach
    void setUp() {
        p = projects.createProject("OWN" + UUID.randomUUID().toString().substring(0, 6), "소속", null);
        biz = projects.createBiz(p, "OB", "소속 업무").id();
        String login = uniqueLogin();
        createUser(login, Role.BA);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        projects.assignBiz(id, Set.of(biz));
        directory.invalidate(id);
        ba = directory.principal(id);
        screen = create(ItemType.SCREEN, Map.of("code", "TMP-SCR-12"));
        otherScreen = create(ItemType.SCREEN, Map.of("code", "TMP-SCR-14"));
        rule = create(ItemType.RULE, Map.of());
    }

    private BatchResult apply(Batch b) {
        return items.apply(ba, p, b);
    }

    private long create(ItemType type, Map<String, Object> more) {
        BatchResult r = apply(creates(type, more));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private Batch creates(ItemType type, Map<String, Object> more) {
        Map<String, Object> values = new HashMap<>(Map.of("name", type.label() + " 하나", "biz", biz));
        values.putAll(more);
        return new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of());
    }

    private BatchResult edit(long id, String field, Object value) {
        return apply(new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of()));
    }

    @Test
    void only요청And명세HaveA소속_andItIsALive화면Or업무규칙OfTheProject() {
        BatchResult onScreen = apply(creates(ItemType.PROGRAM, Map.of("ownerItem", screen)));
        assertThat(onScreen.rejected()).extracting("code").containsExactly("INVALID_OWNER");
        long program = onScreen.createdIds().getFirst();
        assertThat(items.get(program).ownerItemId()).isNull();

        long spec = create(ItemType.BA_REQ, Map.of());
        assertThat(edit(spec, "ownerItem", program).rejected()).extracting("code").containsExactly("INVALID_OWNER");
        long elsewhere = projects.createProject("OWX" + UUID.randomUUID().toString().substring(0, 6), "남의", null);
        assertThat(edit(spec, "ownerItem", otherProjectScreen(elsewhere)).rejected()).extracting("code").containsExactly("INVALID_OWNER");
        assertThat(edit(spec, "ownerSeq", 3).rejected()).extracting("code").containsExactly("READ_ONLY");
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(), List.of(rule), List.of(), List.of())).rejected()).isEmpty();
        assertThat(edit(spec, "ownerItem", rule).rejected()).as("a deleted 업무 규칙").extracting("code").containsExactly("INVALID_OWNER");
    }

    private long otherProjectScreen(long project) {
        return jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, created_by, updated_by)
                values (?, 'SCREEN', 'X-1', '남의 화면', 'a0', ?, ?) returning id""").param(project).param(ba.id()).param(ba.id())
                .query(Long.class).single();
    }

    @Test
    void a명세IsNumberedUnderIts소속_aNew소속GivesTheNextNumber_andTheOldAliasStaysInHistory() {
        long first = create(ItemType.BA_REQ, Map.of("ownerItem", screen));
        long second = create(ItemType.BA_REQ, Map.of("ownerItem", screen));
        long request = create(ItemType.BIZ_REQ, Map.of("ownerItem", screen));
        assertThat(items.get(first).ownerSeq()).isEqualTo(1);
        assertThat(items.get(second).ownerSeq()).isEqualTo(2);
        assertThat(items.get(request).ownerItemId()).isEqualTo(screen);
        assertThat(items.get(request).ownerSeq()).as("a 요청 is not numbered").isNull();

        long elsewhere = create(ItemType.BA_REQ, Map.of("ownerItem", otherScreen));
        assertThat(edit(second, "ownerItem", otherScreen).rejected()).isEmpty();
        assertThat(items.get(second).ownerSeq()).isEqualTo(2);
        assertThat(items.get(elsewhere).ownerSeq()).isEqualTo(1);
        long third = create(ItemType.BA_REQ, Map.of("ownerItem", screen));
        assertThat(items.get(third).ownerSeq()).as("the numbers given stay given").isEqualTo(2);

        String alias = jdbc.sql("select old_value #>> '{}' from item_history where item_id = ? and op = 'EVENT' and field = 'alias'")
                .param(second).query(String.class).single();
        assertThat(alias).isEqualTo("TMP-SCR-12-02");
        assertThat(search.search(p, "TMP-SCR-14-02", Set.of(), 10).items()).extracting(h -> h.item().id()).contains(second);

        assertThat(edit(second, "ownerItem", null).rejected()).isEmpty();
        assertThat(items.get(second).ownerSeq()).isNull();
    }

    @Test
    void aComponentIsOneOfThe소속화면sIoRows() {
        long io = items.apply(ba, p, new Batch(List.of(new NewItem(ItemType.SCREEN_IO, screen, null, Map.of("name", "계좌번호", "fields.io", "입력"))),
                List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();
        long spec = create(ItemType.BA_REQ, Map.of("ownerItem", screen, "ownerPart", io));
        assertThat(items.get(spec).ownerPartId()).isEqualTo(io);
        long onRule = create(ItemType.BA_REQ, Map.of("ownerItem", rule));
        assertThat(edit(onRule, "ownerPart", io).rejected()).extracting("code").containsExactly("INVALID_PART");
        assertThat(edit(spec, "ownerItem", rule).rejected()).isEmpty();
        assertThat(items.get(spec).ownerPartId()).as("a component of the old 화면 goes").isNull();
    }

    @Test
    void theOwnerPageShowsComponents명세OtherRequirementsAnd요청() {
        long io = items.apply(ba, p, new Batch(List.of(new NewItem(ItemType.SCREEN_IO, screen, null, Map.of("name", "계좌번호", "fields.io", "입력"))),
                List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();
        long mine = create(ItemType.BA_REQ, Map.of("ownerItem", screen, "ownerPart", io));
        long ruled = create(ItemType.BA_REQ, Map.of("ownerItem", rule));
        links.add(ba, LinkType.REQ_ITEM, ruled, io, Map.of());
        long request = create(ItemType.BIZ_REQ, Map.of("ownerItem", screen));
        links.add(ba, LinkType.REFINES, request, mine, Map.of());

        OwnerPage page = owners.page(p, screen);
        assertThat(page.owner().code()).isEqualTo("TMP-SCR-12");
        assertThat(page.parts()).extracting(OwnerPage.Part::id, OwnerPage.Part::specs).containsExactly(org.assertj.core.groups.Tuple.tuple(io, 1L));
        assertThat(page.specs()).extracting(OwnerPage.Spec::alias, OwnerPage.Spec::kind).containsExactly(
                org.assertj.core.groups.Tuple.tuple("TMP-SCR-12-01", SpecKind.CHANGED));
        assertThat(page.others()).extracting(OwnerPage.Spec::id, OwnerPage.Spec::ownerItemId, OwnerPage.Spec::kind)
                .containsExactly(org.assertj.core.groups.Tuple.tuple(ruled, rule, SpecKind.CURRENT));
        assertThat(page.requests()).extracting(OwnerPage.Request::id).containsExactly(request);
        assertThat(page.uses()).isEmpty();
        assertThat(owners.split(p, request).specs()).extracting(OwnerPage.Spec::id).containsExactly(mine);
        assertThat(owners.belong(p, mine).parts()).extracting(OwnerService.Ref::id).containsExactly(io);
    }

    @Test
    void anRfp요구사항PageGathersIts명세StraightOrThroughIts요청_withThe규칙TheyReachAndWhatTheyReach() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long goal = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.GOAL, null, null, Map.of("name", "계좌번호 자릿수 확대", "biz", biz,
                "owner", ba.login()))), List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();
        long straight = create(ItemType.BA_REQ, Map.of("ownerItem", rule));
        long request = create(ItemType.BIZ_REQ, Map.of());
        long refined = create(ItemType.BA_REQ, Map.of("ownerItem", screen));
        create(ItemType.BA_REQ, Map.of());
        long it = items.apply(admin, p, creates(ItemType.IT_REQ, Map.of())).createdIds().getFirst();
        long program = items.apply(admin, p, creates(ItemType.PROGRAM, Map.of())).createdIds().getFirst();
        links.add(admin, LinkType.GOAL_BA, goal, straight, Map.of());
        links.add(admin, LinkType.GOAL_REQ, goal, request, Map.of());
        links.add(ba, LinkType.REFINES, request, refined, Map.of());
        links.add(admin, LinkType.GOAL_IT, goal, it, Map.of());
        links.add(admin, LinkType.REQ_ITEM, refined, program, Map.of());

        GoalPage page = owners.goal(ba, p, goal);
        assertThat(page.goal().owners()).hasSize(1);
        assertThat(page.specs()).extracting(OwnerPage.Spec::id, OwnerPage.Spec::kind, OwnerPage.Spec::bizId).containsExactlyInAnyOrder(
                org.assertj.core.groups.Tuple.tuple(straight, SpecKind.CHANGED, biz), org.assertj.core.groups.Tuple.tuple(refined, SpecKind.CHANGED, biz));
        assertThat(page.grounds().get(refined)).extracting(GoalPage.Ref::id).containsExactly(request);
        assertThat(page.grounds()).doesNotContainKey(straight);
        assertThat(page.requests()).extracting(GoalPage.Row::id).containsExactly(request);
        assertThat(page.its()).extracting(GoalPage.Row::id).containsExactly(it);
        assertThat(page.rules()).extracting(GoalPage.Rule::id, GoalPage.Rule::kind).containsExactly(org.assertj.core.groups.Tuple.tuple(rule, SpecKind.CHANGED));
        assertThat(page.impact()).containsExactly(new GoalPage.Count(ItemType.PROGRAM, 1));
        assertThat(page.todo()).isEqualTo(new GoalPage.Todo(0, 0, 0));
        assertThat(owners.goals(p)).containsExactly(new GoalPage.Card(goal, page.goal().code(), "계좌번호 자릿수 확대", page.goal().status(),
                page.goal().owners(), 2, 0, 1, 1, 0));
        assertThat(owners.page(p, rule).specs()).extracting(OwnerPage.Spec::kind).as("a 명세 an RFP 요구사항 holds is a change")
                .containsExactly(SpecKind.CHANGED);
    }

    @Test
    void the업무홈CountsIts명세ByKind_withTheRfp요구사항TheyHangFrom_theImprovementsWithoutOne_andIts화면And규칙() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long goal = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.GOAL, null, null, Map.of("name", "계좌번호 자릿수 확대", "biz", biz))),
                List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();
        long straight = create(ItemType.BA_REQ, Map.of("ownerItem", rule));
        links.add(admin, LinkType.GOAL_BA, goal, straight, Map.of());
        long small = create(ItemType.BA_REQ, Map.of("ownerItem", screen));
        links.add(ba, LinkType.REFINES, create(ItemType.BIZ_REQ, Map.of()), small, Map.of());
        create(ItemType.BA_REQ, Map.of("ownerItem", otherScreen));

        BizHome home = bizHome.home(p, List.of(biz));
        assertThat(home.people()).extracting(BizHome.Person::role).containsExactly(Role.BA);
        assertThat(home.kinds()).isEqualTo(new BizHome.Kinds(1, 2, 0));
        assertThat(home.goals()).extracting(BizHome.Goal::id, BizHome.Goal::specs).containsExactly(org.assertj.core.groups.Tuple.tuple(goal, 1L));
        assertThat(home.loose()).extracting(OwnerPage.Spec::id).as("a change no RFP 요구사항 holds").containsExactly(small);
        assertThat(home.places()).extracting(BizHome.Place::id, BizHome.Place::kind, BizHome.Place::specs).containsExactly(
                org.assertj.core.groups.Tuple.tuple(rule, SpecKind.CHANGED, 1L), org.assertj.core.groups.Tuple.tuple(screen, SpecKind.CHANGED, 1L),
                org.assertj.core.groups.Tuple.tuple(otherScreen, SpecKind.CURRENT, 1L));
        assertThat(bizHome.home(p, List.of()).kinds()).as("the whole project").isEqualTo(new BizHome.Kinds(1, 2, 0));
    }

    @Test
    void aListOf화면ShowsThe명세And요청UnderEach_명세FirstByNumber() {
        long second = create(ItemType.BA_REQ, Map.of("ownerItem", screen, "name", "둘째"));
        long first = create(ItemType.BA_REQ, Map.of("ownerItem", screen, "name", "첫째"));
        edit(second, "ownerItem", otherScreen);
        edit(second, "ownerItem", screen);
        long request = create(ItemType.BIZ_REQ, Map.of("ownerItem", screen));
        long ruled = create(ItemType.BA_REQ, Map.of("ownerItem", rule));
        long gone = create(ItemType.BA_REQ, Map.of("ownerItem", otherScreen));
        apply(new Batch(List.of(), List.of(), List.of(gone), List.of(), List.of()));

        List<OwnerService.Under> rows = owners.owned(p, ItemType.SCREEN).rows();
        assertThat(rows).extracting(OwnerService.Under::id).containsExactly(first, second, request);
        assertThat(rows).extracting(OwnerService.Under::ownerItemId).containsOnly(screen);
        // 둘째 came first, then left and came back: it is numbered after 첫째.
        assertThat(rows).extracting(OwnerService.Under::alias).containsExactly("TMP-SCR-12-02", "TMP-SCR-12-03", null);
        assertThat(owners.owned(p, ItemType.RULE).rows()).extracting(OwnerService.Under::id).containsExactly(ruled);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> owners.owned(p, ItemType.BA_REQ)).hasMessageContaining("화면이나 업무 규칙");
    }

    @Test
    void a화면UsesItsProcessesAndPrograms_shownOnItsPageProcessesFirst() {
        long program = create(ItemType.PROGRAM, Map.of("name", "계좌 조회 프로그램"));
        long process = create(ItemType.PROCESS, Map.of("name", "계좌 조회"));
        long gone = create(ItemType.PROGRAM, Map.of("name", "지운 프로그램"));
        links.add(ba, LinkType.USES, screen, program, Map.of());
        long processLink = links.add(ba, LinkType.USES, screen, process, Map.of()).id();
        links.add(ba, LinkType.USES, screen, gone, Map.of());
        apply(new Batch(List.of(), List.of(), List.of(gone), List.of(), List.of()));

        assertThat(owners.page(p, screen).uses()).extracting(OwnerPage.Use::id, OwnerPage.Use::type)
                .containsExactly(org.assertj.core.groups.Tuple.tuple(process, ItemType.PROCESS), org.assertj.core.groups.Tuple.tuple(program, ItemType.PROGRAM));
        assertThat(owners.page(p, screen).uses().getFirst().linkId()).isEqualTo(processLink);
        assertThat(owners.page(p, rule).uses()).isEmpty();
    }
}
