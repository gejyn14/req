package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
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
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.RequirementCorpus;
import req.support.RequirementCorpus.Req;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** GET /api/projects/{p}/items/similar: the live requirements most like what a 현업 is writing, best first. */
class SimilarItemsTest extends IntegrationTest {

    @Autowired ProjectService projects;
    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Autowired TransactionTemplate tx;

    private UserPrincipal admin;
    private long p;
    private long biz;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("SI" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "유사", null);
        biz = projects.createBiz(p, "SI1", "유사 업무").id();
    }

    private List<Long> create(long project, long bizId, List<Req> reqs) {
        List<Long> out = new ArrayList<>();
        for (int from = 0; from < reqs.size(); from += 200) {
            List<NewItem> creates = reqs.subList(from, Math.min(from + 200, reqs.size())).stream()
                    .map(r -> new NewItem(r.type(), null, null, Map.<String, Object>of("name", r.name(), "biz", bizId, "fields.content", r.body())))
                    .toList();
            BatchResult r = items.apply(admin, project, new Batch(creates, List.of(), List.of(), List.of(), List.of()));
            assertThat(r.rejected()).isEmpty();
            out.addAll(r.createdIds());
        }
        return out;
    }

    private long create(ItemType type, String name, String body) {
        return create(p, biz, List.of(new Req(0, type, name, body))).get(0);
    }

    private static String query(String types, String name, String text, Long exclude) {
        StringBuilder q = new StringBuilder("?types=").append(types);
        if (name != null) q.append("&name=").append(URLEncoder.encode(name, StandardCharsets.UTF_8));
        if (text != null) q.append("&text=").append(URLEncoder.encode(text, StandardCharsets.UTF_8));
        if (exclude != null) q.append("&exclude=").append(exclude);
        return q.toString();
    }

    private TestResponse similar(TestSession s, long project, String name, String text, Long exclude) {
        return s.get("/api/projects/" + project + "/items/similar" + query("BIZ_REQ,BA_REQ", name, text, exclude));
    }

    private List<Long> ids(TestResponse r) {
        assertThat(r.status()).isEqualTo(200);
        List<Long> out = new ArrayList<>();
        r.json().forEach(x -> out.add(x.path("id").asLong()));
        return out;
    }

    @Test
    void theNearDuplicatesOfARequirementComeFirstWithWhatTheListShows() {
        long a = create(ItemType.BIZ_REQ, "계좌 잔고 엑셀 다운로드", "조회한 계좌 잔고를 엑셀 파일로 내려받을 수 있어야 합니다. 지금은 단말 화면에서 화면을 복사해 엑셀에 붙여 넣고 있습니다.");
        long b = create(ItemType.BA_REQ, "계좌 잔고를 엑셀 파일로 저장", "화면의 계좌 잔고를 엑셀로 저장할 수 있으면 좋겠습니다. 내려받은 파일에는 기준일이 남아야 합니다.");
        create(ItemType.BIZ_REQ, "미수금 알림 발송", "미수금이 생기면 고객에게 문자로 알려야 합니다.");
        create(ItemType.BIZ_REQ, "펀드 기준가 자동 계산", "펀드 기준가를 매일 마감 후 시스템이 자동으로 계산해야 합니다.");
        create(ItemType.BIZ_REQ, "고객 등급 변경 승인 절차", "고객 등급을 바꿀 때는 책임자 승인을 받은 뒤 반영되어야 합니다.");

        TestResponse r = similar(admin(), p, "계좌 잔고 엑셀 내려받기", "계좌 잔고를 엑셀로 내려받고 싶습니다.", null);
        assertThat(ids(r).subList(0, 2)).containsExactlyInAnyOrder(a, b);
        JsonNode first = r.json().get(0);
        assertThat(first.path("type").asString()).isIn("BIZ_REQ", "BA_REQ");
        assertThat(first.path("code").asString()).isNotBlank();
        assertThat(first.path("name").asString()).contains("계좌 잔고");
        assertThat(first.path("bizId").asLong()).isEqualTo(biz);
        assertThat(first.has("status")).isTrue();
        double s0 = first.path("score").asDouble();
        double s1 = r.json().get(1).path("score").asDouble();
        assertThat(s0).isGreaterThanOrEqualTo(s1).isLessThanOrEqualTo(1.0);
    }

    @Test
    void inASyntheticCorpusMostRequirementsFindADuplicateInTheTopThreeAndMoreTextFindsMore() {
        RequirementCorpus.Corpus c = new RequirementCorpus(11).corpus(60, 0);
        List<Long> ids = create(p, biz, c.existing());
        Map<Long, Integer> topicOf = new HashMap<>();
        for (int k = 0; k < ids.size(); k++) topicOf.put(ids.get(k), c.existing().get(k).topic());
        TestSession s = admin();
        int byName = 0;
        int whole = 0;
        for (Req q : c.queries()) {
            if (similar(s, p, q.name(), null, null).json().valueStream().limit(3).anyMatch(x -> topicOf.get(x.path("id").asLong()) == q.topic())) {
                byName++;
            }
            if (similar(s, p, q.name(), q.body(), null).json().valueStream().limit(3).anyMatch(x -> topicOf.get(x.path("id").asLong()) == q.topic())) {
                whole++;
            }
        }
        assertThat(byName).as("of 60 queries by name, a duplicate in the top 3").isGreaterThanOrEqualTo(48);
        assertThat(whole).as("of 60 queries with the body written, a duplicate in the top 3").isGreaterThanOrEqualTo(51).isGreaterThanOrEqualTo(byName);
    }

    @Test
    void onlyLiveItemsOfTheProjectShowAndNeverTheOneBeingWritten() {
        String name = "외화 환전 내역 대외 전송";
        String body = "외화 환전 내역을 외부 기관에 매일 파일로 보내야 합니다.";
        long live = create(ItemType.BIZ_REQ, name, body);
        long mine = create(ItemType.BIZ_REQ, name, body);
        long deleted = create(ItemType.BIZ_REQ, name, body);
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(deleted), List.of(), List.of())).rejected()).isEmpty();
        long other = projects.createProject("SO" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "다른", null);
        long elsewhere = create(other, projects.createBiz(other, "SO1", "다른 업무").id(), List.of(new Req(0, ItemType.BIZ_REQ, name, body))).get(0);
        long screen = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, Map.of("name", name, "biz", biz))), List.of(),
                List.of(), List.of(), List.of())).createdIds().get(0);

        List<Long> found = ids(similar(admin(), p, name, body, mine));
        assertThat(found).contains(live).doesNotContain(mine, deleted, elsewhere, screen);
        assertThat(ids(similar(admin(), p, name, body, null))).contains(live, mine);
    }

    @Test
    void someoneElsesDraftIsNotOffered_oneSubmittedIs_andTheWritersOwnDraftIs() {
        String name = "해외 주식 체결 내역 메일 발송";
        String body = "해외 주식 체결 내역을 매일 고객에게 메일로 보내야 합니다.";
        long draft = create(ItemType.BIZ_REQ, name, body);
        TestSession colleague = loginFresh(uniqueLogin(), Role.BUSINESS);
        assertThat(ids(similar(colleague, p, name, body, null))).as("작성중 by admin").doesNotContain(draft);
        assertThat(ids(similar(admin(), p, name, body, null))).as("the writer's own draft").contains(draft);

        jdbc.sql("update item set status = '제출' where id = ?").param(draft).update();
        assertThat(ids(similar(colleague, p, name, body, null))).contains(draft);
    }

    @Test
    void everySignedInRoleMayAskAndNobodyElse() {
        long id = create(ItemType.BIZ_REQ, "휴면 계좌 조회 화면", "휴면 계좌를 영업점별로 조회할 수 있어야 합니다.");
        jdbc.sql("update item set status = '제출' where id = ?").param(id).update();
        for (Role role : Role.values()) {
            assertThat(ids(similar(loginFresh(uniqueLogin(), role), p, "휴면 계좌 조회", null, null))).as(role.name()).contains(id);
        }
        assertThat(similar(anon(), p, "휴면 계좌 조회", null, null).status()).isEqualTo(401);
    }

    @Test
    void textUnderThreeCharactersFindsNothing() {
        create(ItemType.BIZ_REQ, "잔고", "잔고");
        TestSession s = admin();
        assertThat(ids(similar(s, p, "잔고", null, null))).isEmpty();
        assertThat(ids(similar(s, p, " 잔", "고 ", null))).isEmpty();
        assertThat(ids(similar(s, p, null, null, null))).isEmpty();
    }

    @Test
    void onlyTheFirst500CharactersOfTheTextCount() {
        long id = create(ItemType.BIZ_REQ, "투자 성향 진단 결과 이력 보관", "투자 성향 진단 결과를 누가 언제 바꿨는지 이력으로 남아야 합니다.");
        String filler = "ㄱ".repeat(500);
        TestSession s = admin();
        assertThat(ids(similar(s, p, null, "투자 성향 진단 결과 이력 보관 " + filler, null))).contains(id);
        TestResponse past = similar(s, p, null, filler + " 투자 성향 진단 결과 이력 보관", null);
        assertThat(ids(past)).doesNotContain(id);
    }

    @Test
    void atMostFiveBestFirst() {
        for (int k = 0; k < 8; k++) create(ItemType.BIZ_REQ, "신탁 보수 자동 계산 " + k, "신탁 보수를 매일 마감 후 시스템이 자동으로 계산해야 합니다.");
        JsonNode r = similar(admin(), p, "신탁 보수 자동 계산", null, null).json();
        assertThat(r.size()).isEqualTo(5);
        for (int k = 1; k < r.size(); k++) assertThat(r.get(k - 1).path("score").asDouble()).isGreaterThanOrEqualTo(r.get(k).path("score").asDouble());
    }

    @Test
    void aRequirementNameIsLookedUpInTheNearestNamesIndex() {
        List<String> plan = tx.execute(st -> {
            // This project is small and the database's statistics may make it look empty, so the planner may read it by
            // item_list and sort; with sorting priced out, only the trigram index gives the nearest names in order.
            jdbc.sql("set local enable_seqscan = off").update();
            jdbc.sql("set local enable_sort = off").update();
            return jdbc.sql("explain " + SearchRepository.similarSql(Set.of(ItemType.BIZ_REQ, ItemType.BA_REQ), true, 5)).param(p).param(0L).param(0L)
                    .param("계좌 잔고").param("계좌 잔고").param("계좌 잔고 조회").query(String.class).list();
        });
        assertThat(String.join("\n", plan)).contains("item_req_name");
    }

    @Test
    void aTypeMustBeNamed() {
        TestSession s = admin();
        assertThat(s.get("/api/projects/" + p + "/items/similar?name=" + URLEncoder.encode("계좌 잔고", StandardCharsets.UTF_8)).status()).isEqualTo(400);
        assertThat(s.get("/api/projects/" + p + "/items/similar?types=FLY&name=x").json().path("code").asString()).isEqualTo("INVALID_TYPE");
    }
}
