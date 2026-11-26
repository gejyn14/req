package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** GET /api/items/{id}/link-suggestions: the likely other ends of a link 연결 추가 is about to make, best first, with why. */
class LinkSuggestionsTest extends IntegrationTest {

    @Autowired ProjectService projects;
    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired UserDirectory directory;
    @Autowired TransactionTemplate tx;

    private UserPrincipal admin;
    private long p;
    private long biz;
    private long otherBiz;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("LS" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "연결 추천", null);
        biz = projects.createBiz(p, "LS1", "추천 업무").id();
        otherBiz = projects.createBiz(p, "LS2", "다른 업무").id();
    }

    private long create(long project, long bizId, ItemType type, String name, String text) {
        String field = type == ItemType.PROGRAM || type == ItemType.TABLE || type == ItemType.ENTITY ? "fields.description" : "fields.content";
        Map<String, Object> values = text == null ? Map.of("name", name, "biz", bizId) : Map.of("name", name, "biz", bizId, field, text);
        BatchResult r = items.apply(admin, project, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private long create(long bizId, ItemType type, String name, String text) {
        return create(p, bizId, type, name, text);
    }

    private void link(LinkType type, long from, long to) {
        links.add(admin, type, from, to, Map.of());
    }

    private TestResponse suggest(TestSession s, long item, LinkType type, String dir, ItemType other) {
        return s.get("/api/items/" + item + "/link-suggestions?type=" + type + "&dir=" + dir + "&other=" + other);
    }

    private static List<Long> ids(TestResponse r) {
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        List<Long> out = new ArrayList<>();
        r.json().forEach(x -> out.add(x.path("item").path("id").asLong()));
        return out;
    }

    private static List<String> why(TestResponse r, long id) {
        for (JsonNode x : r.json()) {
            if (x.path("item").path("id").asLong() == id) {
                List<String> out = new ArrayList<>();
                x.path("why").forEach(w -> out.add(w.asString()));
                return out;
            }
        }
        throw new AssertionError(id + " not suggested in " + r.json());
    }

    @Test
    void aScreenNamedLikeTheRequirementComesFirstWithWhatTheListShowsAndWhy() {
        long ba = create(biz, ItemType.BA_REQ, "계좌 잔고 엑셀 다운로드", "조회한 계좌 잔고를 엑셀 파일로 내려받을 수 있어야 한다.");
        long same = create(biz, ItemType.SCREEN, "계좌 잔고 엑셀 다운로드", "계좌 잔고를 기준일별로 내려받는 화면이다.");
        long popup = create(otherBiz, ItemType.SCREEN, "계좌잔고 다운로드 팝업", "계좌 잔고 파일을 고르는 팝업이다.");
        long unrelated = create(biz, ItemType.SCREEN, "미수금 알림 설정", "미수금 알림을 받을 고객을 정하는 화면이다.");

        TestResponse r = suggest(admin(), ba, LinkType.REQ_ITEM, "out", ItemType.SCREEN);
        assertThat(ids(r)).startsWith(same).contains(popup).doesNotContain(unrelated);
        JsonNode first = r.json().get(0).path("item");
        assertThat(first.path("type").asString()).isEqualTo("SCREEN");
        assertThat(first.path("code").asString()).isNotBlank();
        assertThat(first.path("name").asString()).isEqualTo("계좌 잔고 엑셀 다운로드");
        assertThat(first.path("bizId").asLong()).isEqualTo(biz);
        assertThat(why(r, same)).containsExactly("NAME", "SAME_BIZ");
        assertThat(why(r, popup)).containsExactly("NAME");
        assertThat(r.json().get(0).path("score").asDouble()).isGreaterThan(r.json().get(1).path("score").asDouble());
    }

    @Test
    void aScreenThatUsesAProgramOfTheRequirementIsSuggestedThoughItsNameIsUnlike() {
        long ba = create(biz, ItemType.BA_REQ, "펀드 기준가 자동 계산", "펀드 기준가를 매일 마감 후 시스템이 자동으로 계산해야 한다.");
        long program = create(biz, ItemType.PROGRAM, "기준가 산출 배치", "기준가를 산출한다.");
        long screen = create(otherBiz, ItemType.SCREEN, "운용 현황 메인", "운용 현황을 한눈에 보는 화면이다.");
        link(LinkType.REQ_ITEM, ba, program);
        link(LinkType.USES, screen, program);

        TestResponse r = suggest(admin(), ba, LinkType.REQ_ITEM, "out", ItemType.SCREEN);
        assertThat(ids(r)).containsExactly(screen);
        assertThat(why(r, screen)).containsExactly("NEIGHBOUR");
    }

    @Test
    void neverOneDeletedLinkedAlreadyOfAnotherProjectOrOfAnotherTypeNorTheItemItself() {
        String name = "외화 환전 내역 대외 전송";
        long ba = create(biz, ItemType.BA_REQ, name, "외화 환전 내역을 외부 기관에 매일 파일로 보내야 한다.");
        long live = create(biz, ItemType.PROGRAM, name, "외화 환전 내역 파일을 만든다.");
        long linked = create(biz, ItemType.PROGRAM, name + " 결과 반영", "외화 환전 내역 전송 결과를 반영한다.");
        long deleted = create(biz, ItemType.PROGRAM, name + " 모듈", "외화 환전 내역을 보낸다.");
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(deleted), List.of(), List.of())).rejected()).isEmpty();
        long screen = create(biz, ItemType.SCREEN, name, "외화 환전 내역 전송 화면이다.");
        long other = projects.createProject("LO" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "다른", null);
        long elsewhere = create(other, projects.createBiz(other, "LO1", "다른 업무").id(), ItemType.PROGRAM, name, "외화 환전 내역을 보낸다.");
        link(LinkType.REQ_ITEM, ba, linked);

        assertThat(ids(suggest(admin(), ba, LinkType.REQ_ITEM, "out", ItemType.PROGRAM))).contains(live).doesNotContain(linked, deleted, elsewhere, screen);
        assertThat(ids(suggest(admin(), live, LinkType.USES, "out", ItemType.PROGRAM))).contains(linked).doesNotContain(live, deleted, elsewhere);
        assertThat(ids(suggest(admin(), linked, LinkType.REQ_ITEM, "in", ItemType.BA_REQ))).doesNotContain(ba);
    }

    @Test
    void aRequirementWithItsGoalGetsNoGoalAndAGoalIsNotOfferedOneThatHasOne() {
        long goal = create(biz, ItemType.GOAL, "고객 자산 현황 일원화", null);
        long taken = create(biz, ItemType.BIZ_REQ, "고객 자산 현황 통합 조회", "고객 자산 현황을 한 화면에서 볼 수 있어야 한다.");
        long free = create(biz, ItemType.BIZ_REQ, "고객 자산 현황 월별 보고", "고객 자산 현황을 월별 보고서로 받아야 한다.");
        link(LinkType.GOAL_REQ, goal, taken);
        long another = create(biz, ItemType.GOAL, "고객 자산 현황 고도화", null);

        assertThat(ids(suggest(admin(), taken, LinkType.GOAL_REQ, "in", ItemType.GOAL))).isEmpty();
        assertThat(ids(suggest(admin(), free, LinkType.GOAL_REQ, "in", ItemType.GOAL))).contains(goal, another);
        assertThat(ids(suggest(admin(), another, LinkType.GOAL_REQ, "out", ItemType.BIZ_REQ))).contains(free).doesNotContain(taken);
    }

    @Test
    void atMostEightBestFirst() {
        long ba = create(biz, ItemType.BA_REQ, "신탁 보수 자동 계산", "신탁 보수를 매일 마감 후 시스템이 자동으로 계산해야 한다.");
        for (int k = 0; k < 12; k++) create(biz, ItemType.PROGRAM, "신탁 보수 자동 계산 " + k, "신탁 보수를 계산한다.");
        JsonNode r = suggest(admin(), ba, LinkType.REQ_ITEM, "out", ItemType.PROGRAM).json();
        assertThat(r.size()).isEqualTo(8);
        for (int k = 1; k < r.size(); k++) assertThat(r.get(k - 1).path("score").asDouble()).isGreaterThanOrEqualTo(r.get(k).path("score").asDouble());
    }

    @Test
    void everySignedInRoleMayAskAndNobodyElse() {
        long ba = create(biz, ItemType.BA_REQ, "휴면 계좌 조회", "휴면 계좌를 영업점별로 조회할 수 있어야 한다.");
        long screen = create(biz, ItemType.SCREEN, "휴면 계좌 조회", "휴면 계좌를 조회하는 화면이다.");
        for (Role role : Role.values()) {
            assertThat(ids(suggest(loginFresh(uniqueLogin(), role), ba, LinkType.REQ_ITEM, "out", ItemType.SCREEN))).as(role.name()).contains(screen);
        }
        assertThat(suggest(anon(), ba, LinkType.REQ_ITEM, "out", ItemType.SCREEN).status()).isEqualTo(401);
    }

    @Test
    void aLinkThatCannotJoinThePairADeletedItemAndAnUnknownWordAreRefused() {
        long ba = create(biz, ItemType.BA_REQ, "고객 등급 변경 승인", "고객 등급을 바꿀 때 책임자 승인을 받아야 한다.");
        long gone = create(biz, ItemType.BA_REQ, "고객 등급 변경 이력", "고객 등급 변경 이력을 남겨야 한다.");
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(gone), List.of(), List.of())).rejected()).isEmpty();
        TestSession s = admin();

        TestResponse mismatch = suggest(s, ba, LinkType.USES, "out", ItemType.TABLE);
        assertThat(mismatch.status()).isEqualTo(400);
        assertThat(mismatch.json().path("code").asString()).isEqualTo("LINK_TYPE_MISMATCH");
        assertThat(suggest(s, ba, LinkType.REQ_ITEM, "in", ItemType.SCREEN).status()).isEqualTo(400);
        assertThat(suggest(s, gone, LinkType.REQ_ITEM, "out", ItemType.SCREEN).status()).isEqualTo(404);
        assertThat(suggest(s, 0, LinkType.REQ_ITEM, "out", ItemType.SCREEN).status()).isEqualTo(404);
        assertThat(s.get("/api/items/" + ba + "/link-suggestions?type=REQ_ITEM&dir=up&other=SCREEN").status()).isEqualTo(400);
        assertThat(s.get("/api/items/" + ba + "/link-suggestions?type=FLY&other=SCREEN").json().path("code").asString()).isEqualTo("INVALID_TYPE");
        assertThat(s.get("/api/items/" + ba + "/link-suggestions?type=REQ_ITEM&other=FLY").json().path("code").asString()).isEqualTo("INVALID_TYPE");
    }

    @Test
    void aRequirementEndIsLookedUpInTheNearestNamesIndex() {
        long req = create(biz, ItemType.BIZ_REQ, "계좌 잔고 조회", "계좌 잔고를 조회할 수 있어야 한다.");
        List<String> plan = tx.execute(st -> {
            // As in SimilarItemsTest: with sorting priced out, only the trigram index gives the nearest names in order.
            jdbc.sql("set local enable_seqscan = off").update();
            jdbc.sql("set local enable_sort = off").update();
            return jdbc.sql("explain " + SearchRepository.linkCandidatesSql(LinkType.REFINES, true, ItemType.BA_REQ, true)).param("x", req)
                    .param("p", p).param("key", "계좌 잔고 조회").param("name", "계좌 잔고 조회").param("whole", "계좌 잔고 조회").query(String.class).list();
        });
        assertThat(String.join("\n", plan)).contains("item_req_name");
    }
}
