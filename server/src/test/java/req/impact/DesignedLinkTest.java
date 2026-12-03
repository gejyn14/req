package req.impact;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.baseline.BaselineService;
import req.change.Lane;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkCells;
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * The user's ruling of 2026-11-28: once 설계 is confirmed, a link change raises 영향확인. A link added, removed or changed
 * on an item a 기준선 of 설계 확정 (or a later 단계) keeps is a change of that item, told and flagged as an edit of it is:
 * what depends on the item is flagged, saying the link and its other end. Before that it is only the 연결 note (D1).
 */
class DesignedLinkTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired LinkCells cells;
    @Autowired ProjectService projects;
    @Autowired BaselineService baselines;
    @Autowired UserDirectory directory;
    @Autowired ApplicationContext context;

    private UserPrincipal admin;
    private UserPrincipal ba;
    private UserPrincipal dev;
    private String biz;
    private long bizId;
    private long p;
    private long table;
    private long program;

    @BeforeEach
    void setUp() {
        clock.set(clock.instant().truncatedTo(ChronoUnit.MILLIS));
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("R" + UUID.randomUUID().toString().substring(0, 8), "설계 확정 연결", null);
        biz = "R" + UUID.randomUUID().toString().substring(0, 3).toUpperCase();
        bizId = projects.createBiz(p, biz, "연결업무").id();
        ba = person(Role.BA);
        dev = person(Role.DEV);
        table = create(new NewItem(ItemType.TABLE, null, null, Map.of("name", "주문", "biz", biz, "origin", "NEW", "owner", ba.id())));
        program = create(new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "주문 등록", "biz", biz, "origin", "NEW", "owner", dev.id())));
        links.add(admin, LinkType.USES, program, table, Map.of());
        drain();
    }

    @Test
    void beforeDesignALinkIsOnlyTheNote() {
        baselines.create(admin, p, "현행", stage("현행 확정"), null);
        long req = create(new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 한도", "biz", biz)));
        drain();
        readAll();
        links.add(admin, LinkType.REQ_ITEM, req, table, Map.of());
        drain();

        assertThat(flags()).as("a 현행 확정 기준선 is not 설계 확정").isZero();
        assertThat(unread(ba)).containsExactly("LINKED " + code(table) + " 관련 요구사항 추가: " + code(req));
        assertThat(unread(dev)).isEmpty();
    }

    @Test
    void afterDesignALinkRaises영향확인OncePerPersonPerBatch() {
        long first = create(new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 한도", "biz", biz)));
        long second = create(new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 취소", "biz", biz)));
        drain();
        baselines.create(admin, p, "설계", stage("설계 확정"), null);
        readAll();
        clock.advance(Duration.ofSeconds(1));
        assertThat(cells.apply(admin, p, List.of(new LinkCells.Cell(table, ItemType.TABLE, "link:REQ_ITEM:in", code(first) + ", " + code(second))))
                .cells().getFirst().refusal()).isNull();
        drain();

        String said = "관련 요구사항 추가: " + code(first) + ", 관련 요구사항 추가: " + code(second);
        assertThat(reasons(program)).containsExactly(code(table) + " " + said);
        assertThat(unread(dev)).as("one 영향확인 note for the batch, not one per link").containsExactly("IMPACT 1 " + said);
        assertThat(unread(ba)).as("the 테이블's 담당 is told of the change of their 테이블").containsExactly("CHANGE " + said);

        readAll();
        jdbc.sql("delete from impact_flag where project_id = ?").param(p).update();
        long linkId = jdbc.sql("select id from link where link_type = 'REQ_ITEM' and from_id = ? and to_id = ?").param(first).param(table)
                .query(Long.class).single();
        clock.advance(Duration.ofSeconds(1));
        links.remove(admin, linkId);
        drain();
        assertThat(reasons(program)).as("a link removed raises it too").containsExactly(code(table) + " 관련 요구사항 삭제: " + code(first));
    }

    /** The item a link lands on is the one that depends on it: a 프로그램's new 테이블 flags what uses the 프로그램, not the 테이블's users. */
    @Test
    void aDesigned프로그램sNewTableFlagsWhatDependsOnThe프로그램() {
        long screen = create(new NewItem(ItemType.SCREEN, null, null, Map.of("name", "주문 화면", "biz", biz, "owner", dev.id())));
        long other = create(new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "주문 조회", "biz", biz, "owner", ba.id())));
        links.add(admin, LinkType.USES, screen, program, Map.of());
        links.add(admin, LinkType.USES, other, table, Map.of());
        long customers = create(new NewItem(ItemType.TABLE, null, null, Map.of("name", "고객", "biz", biz, "origin", "NEW")));
        drain();
        baselines.create(admin, p, "설계", stage("설계 확정"), null);
        readAll();
        clock.advance(Duration.ofSeconds(1));
        links.add(admin, LinkType.USES, program, customers, Map.of());
        drain();

        assertThat(reasons(screen)).containsExactly(code(program) + " 사용 추가: " + code(customers));
        assertThat(flags()).as("the 테이블's other users are not flagged").isEqualTo(1);
        assertThat(unread(dev)).containsExactly("IMPACT 1 사용 추가: " + code(customers));
    }

    /** A child row lands on its parent: a 컬럼's new requirement flags the 테이블's users, naming the 컬럼. */
    @Test
    void aDesigned컬럼sLinkFlagsThe테이블sUsersNamingThe컬럼() {
        long column = create(new NewItem(ItemType.TABLE_COLUMN, table, null, Map.of("code", "C0", "name", "주문 번호")));
        long req = create(new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 번호 체계", "biz", biz)));
        drain();
        baselines.create(admin, p, "설계", stage("설계 확정"), null);
        readAll();
        clock.advance(Duration.ofSeconds(1));
        links.add(admin, LinkType.REQ_ITEM, req, column, Map.of());
        drain();

        assertThat(reasons(program)).containsExactly(code(table) + " C0 관련 요구사항 추가: " + code(req));
    }

    @Test
    void afterDesignAMapsLinkStillTellsNobody() {
        long entity = create(new NewItem(ItemType.ENTITY, null, null, Map.of("name", "주문 엔터티", "biz", biz, "owner", dev.id())));
        drain();
        baselines.create(admin, p, "설계", stage("설계 확정"), null);
        readAll();
        links.add(admin, LinkType.MAPS, entity, table, Map.of());
        drain();

        assertThat(flags()).isZero();
        assertThat(unread(ba)).isEmpty();
        assertThat(unread(dev)).isEmpty();
    }

    /** A later 단계 is past 설계 확정 too; an item made after the 기준선 was never confirmed, so its links only tell. */
    @Test
    void aLater단계CountsAndAnItemMadeAfterTheBaselineDoesNot() {
        baselines.create(admin, p, "착수", stage("개발 착수"), null);
        long fresh = create(new NewItem(ItemType.TABLE, null, null, Map.of("name", "배송", "biz", biz, "origin", "NEW", "owner", ba.id())));
        long req = create(new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "주문 한도", "biz", biz)));
        links.add(admin, LinkType.USES, program, fresh, Map.of());
        drain();
        long screen = create(new NewItem(ItemType.SCREEN, null, null, Map.of("name", "배송 화면", "biz", biz, "owner", dev.id())));
        drain();
        readAll();
        jdbc.sql("delete from impact_flag where project_id = ?").param(p).update();
        clock.advance(Duration.ofSeconds(1));
        links.add(admin, LinkType.REQ_ITEM, req, table, Map.of());
        links.add(admin, LinkType.REQ_ITEM, req, fresh, Map.of());
        links.add(admin, LinkType.USES, screen, program, Map.of());
        drain();

        assertThat(reasons(program)).containsExactly(code(table) + " 관련 요구사항 추가: " + code(req));
        assertThat(flags()).as("the 배송 테이블 and the new 화면 were never in a 기준선").isEqualTo(1);
    }

    /**
     * F2's hub: a 테이블 2,491 프로그램 of 150 개발자 use. Its new requirement after 설계 확정 flags every 프로그램 and is one
     * unread note to each 개발자, the 테이블's own 담당 included (one 영향확인 note that says the link, not two).
     */
    @Test
    void aDesignedHubsNewLinkIsOneNotePerDeveloper() {
        int developers = 150;
        int programs = 2_491;
        String hash = new BCryptPasswordEncoder(4).encode(PW);
        String stem = "r2h" + UUID.randomUUID().toString().substring(0, 6);
        List<String> logins = IntStream.range(0, developers).mapToObj(k -> stem + "d" + k).toList();
        List<Long> devs = jdbc.sql("""
                insert into app_user (login, display_name, password_hash, role, must_change_password)
                select t.login, '개발 ' || t.login, ?, 'DEV', false from unnest(?::text[]) with ordinality t(login, n) order by t.n
                returning id""").param(hash).param(logins.toArray(String[]::new)).query(Long.class).list();
        long hub = create(new NewItem(ItemType.TABLE, null, null, Map.of("name", "거래", "biz", biz, "origin", "NEW")));
        List<NewItem> news = IntStream.range(0, programs).mapToObj(i -> new NewItem(ItemType.PROGRAM, null, null, Map.of("name", "거래 " + i, "biz", biz)))
                .toList();
        BatchResult made = items.apply(admin, p, new Batch(news, List.of(), List.of(), List.of(), List.of()));
        assertThat(made.rejected()).isEmpty();
        Long[] ids = made.createdIds().toArray(Long[]::new);
        Long[] owners = IntStream.range(0, programs).mapToObj(i -> devs.get(i % developers)).toArray(Long[]::new);
        jdbc.sql("update item i set owner_ids = array_remove(array[o.owner], null) from unnest(?::bigint[], ?::bigint[]) o(id, owner) where i.id = o.id").param(ids).param(owners)
                .update();
        jdbc.sql("update item set owner_ids = array_remove(array[?::bigint], null) where id = ?").param(devs.getFirst()).param(hub).update();
        jdbc.sql("""
                insert into link (project_id, link_type, from_id, to_id, attrs, created_by, created_at)
                select ?, 'USES', u.id, ?, '{}', ?, now() from unnest(?::bigint[]) u(id)""").param(p).param(hub).param(admin.id()).param(ids).update();
        long req = create(new NewItem(ItemType.BA_REQ, null, null, Map.of("name", "거래 한도", "biz", biz)));
        drain();
        baselines.create(admin, p, "설계", stage("설계 확정"), null);
        readAll();
        clock.advance(Duration.ofSeconds(1));

        links.add(admin, LinkType.REQ_ITEM, req, hub, Map.of());
        long start = System.nanoTime();
        drain();
        System.out.printf("R2_HUB drain %d ms for %d flags%n", (System.nanoTime() - start) / 1_000_000, programs);

        assertThat(jdbc.sql("select count(*) from impact_flag where source_id = ?").param(hub).query(Long.class).single()).isEqualTo(programs);
        List<Map<String, Object>> perPerson = jdbc.sql("""
                select user_id, count(*) as n, min(kind) as kind from notification where project_id = ? and read_at is null group by user_id""")
                .param(p).query().listOfRows();
        assertThat(perPerson).hasSize(developers);
        assertThat(perPerson).allSatisfy(r -> {
            assertThat(((Number) r.get("n")).intValue()).isEqualTo(1);
            assertThat(r.get("kind")).isEqualTo("IMPACT");
        });
        String hubOwners = jdbc.sql("select summary->'lines'->0->>'what' from notification where project_id = ? and user_id = ? and read_at is null")
                .param(p).param(devs.getFirst()).query(String.class).single();
        assertThat(hubOwners).isEqualTo("관련 요구사항 추가");
    }

    private long stage(String name) {
        return baselines.stages(p).stream().filter(s -> s.name().equals(name)).findFirst().orElseThrow().id();
    }

    private String code(long item) {
        return jdbc.sql("select code from item where id = ?").param(item).query(String.class).single();
    }

    private long flags() {
        return jdbc.sql("select count(*) from impact_flag where project_id = ?").param(p).query(Long.class).single();
    }

    private void readAll() {
        jdbc.sql("update notification set read_at = now() where project_id = ? and read_at is null").param(p).update();
    }

    /** Each unread note of the user in the project: its kind, an IMPACT's count, and what it says changed. */
    private List<String> unread(UserPrincipal u) {
        List<String> out = new ArrayList<>();
        jdbc.sql("select kind, count, summary::text from notification where project_id = ? and user_id = ? and read_at is null order by id")
                .param(p).param(u.id())
                .query(rs -> {
                    String kind = rs.getString(1);
                    req.change.Summary s = req.change.Summary.parse(rs.getString(3));
                    out.add(kind + (kind.equals("IMPACT") ? " " + rs.getInt(2) : "") + " " + (s == null ? "" : s.text()));
                });
        return out;
    }

    /** The item's open 영향확인: its source's code and what it says. */
    private List<String> reasons(long item) {
        List<String> out = new ArrayList<>();
        jdbc.sql("""
                select s.code, m.summary::text from impact_flag f join item s on s.id = f.source_id left join impact_summary m on m.rev = f.summary_rev
                where f.item_id = ? order by f.source_id""").param(item)
                .query(rs -> {
                    req.change.Summary s = req.change.Summary.parse(rs.getString(2));
                    out.add(rs.getString(1) + " " + (s == null ? "" : s.text()));
                });
        return out;
    }

    private long create(NewItem item) {
        BatchResult r = items.apply(admin, p, new Batch(List.of(item), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        LaneHandler[] real = context.getBeansOfType(LaneHandler.class).values().stream()
                .filter(h -> h.lane() == Lane.IMPACT || h.lane() == Lane.NOTIFY).toArray(LaneHandler[]::new);
        RecordingLanes.with(context, real).drainNow();
    }

    private UserPrincipal person(Role role) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        projects.assignBiz(id, Set.of(bizId));
        directory.invalidate(id);
        return directory.principal(id);
    }
}
