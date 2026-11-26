package req.flow;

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
import req.meta.FieldType;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/** 제출, 재제출 and 확인요청 hand a requirement to someone else: the server refuses them while a required part is empty. */
class SubmitRequiredTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired TemplateService templates;
    @Autowired LinkService links;

    private UserPrincipal admin;
    private UserPrincipal ba;
    private UserPrincipal writer;
    private long p;
    private long biz;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("SR" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "필수", null);
        biz = projects.createBiz(p, "SR1", "필수 업무").id();
        ba = person(Role.BA, biz);
        writer = person(Role.BUSINESS);
    }

    private UserPrincipal person(Role role, Long... bizIds) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        if (bizIds.length > 0) projects.assignBiz(id, Set.of(bizIds));
        directory.invalidate(id);
        return directory.principal(id);
    }

    private TestSession session(UserPrincipal u) {
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", u.login(), "password", PW)).status()).isEqualTo(200);
        return s;
    }

    private long create(UserPrincipal u, ItemType type, Map<String, Object> values) {
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void edit(UserPrincipal u, long id, String field, Object value) {
        BatchResult r = items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
    }

    private TestResponse act(TestSession s, long id, Action a) {
        Map<String, Object> body = new HashMap<>();
        body.put("action", a.name());
        body.put("seenStatus", items.get(id).status());
        return s.post("/api/items/" + id + "/flow", body);
    }

    /** The refusal the button of the action shows (null: allowed), as GET flow gives it. */
    private static String refusalOf(TestResponse view, Action a) {
        for (JsonNode x : view.json().path("actions")) {
            if (x.path("action").asString().equals(a.name())) return x.path("refusal").isNull() ? null : x.path("refusal").asString();
        }
        throw new AssertionError(a + " not offered: " + view.json());
    }

    private static List<String> missing(TestResponse r) {
        return r.json().path("missing").valueStream().map(JsonNode::asString).toList();
    }

    @Test
    void aBizReqWithAnEmpty요구내용IsNotSubmittedFrom상세AndTheFieldIsNamed() {
        long id = create(writer, ItemType.BIZ_REQ, Map.of("name", "미수금 알림 발송", "biz", biz));
        TestSession s = session(writer);

        assertThat(refusalOf(s.get("/api/items/" + id + "/flow"), Action.SUBMIT)).isEqualTo("필수 항목이 비어 있습니다: 요구 내용");
        TestResponse r = act(s, id, Action.SUBMIT);
        assertThat(r.status()).isEqualTo(409);
        assertThat(r.json().path("code").asString()).isEqualTo("REFUSED");
        assertThat(r.json().path("message").asString()).isEqualTo("필수 항목이 비어 있습니다: 요구 내용");
        assertThat(missing(r)).containsExactly("fields.content");
        assertThat(items.get(id).status()).isEqualTo("작성중");

        edit(writer, id, "fields.content", "미수금이 생기면 고객에게 문자로 알려야 합니다.");
        assertThat(refusalOf(s.get("/api/items/" + id + "/flow"), Action.SUBMIT)).isNull();
        assertThat(act(s, id, Action.SUBMIT).status()).isEqualTo(200);
        assertThat(items.get(id).status()).isEqualTo("제출");
    }

    @Test
    void aBizReqWithout업무IsNotSubmittedEither() {
        long id = create(writer, ItemType.BIZ_REQ, Map.of("name", "업무 없는 요구사항", "fields.content", "어느 업무인지 적지 않았습니다."));
        TestResponse r = act(session(writer), id, Action.SUBMIT);
        assertThat(r.status()).isEqualTo(409);
        assertThat(r.json().path("message").asString()).isEqualTo("필수 항목이 비어 있습니다: 업무");
        assertThat(missing(r)).containsExactly("biz");
    }

    @Test
    void theFieldsOfThe업무CountAField업무HidesDoesNotAndOnlyTheAuthorLearnsWhatIsMissing() {
        templates.addBizField(admin, p, ItemType.BIZ_REQ, biz, "요청 근거", FieldType.TEXT, Map.of(), true);
        long other = projects.createBiz(p, "SR2", "숨김 업무").id();
        templates.setHidden(admin, p, ItemType.BIZ_REQ, other, Set.of("content"));
        long both = create(writer, ItemType.BIZ_REQ, Map.of("name", "근거가 필요한 요구사항", "biz", biz));
        long hidden = create(writer, ItemType.BIZ_REQ, Map.of("name", "내용을 숨긴 업무의 요구사항", "biz", other));

        TestResponse r = act(session(writer), both, Action.SUBMIT);
        assertThat(r.json().path("message").asString()).isEqualTo("필수 항목이 비어 있습니다: 요구 내용, 요청 근거");
        assertThat(missing(r)).hasSize(2).first().isEqualTo("fields.content");
        assertThat(act(session(writer), hidden, Action.SUBMIT).status()).isEqualTo(200);

        TestResponse stranger = act(session(person(Role.BUSINESS)), both, Action.SUBMIT);
        assertThat(stranger.status()).isEqualTo(409);
        assertThat(stranger.json().path("message").asString()).isEqualTo("작성자나 관리자만 할 수 있습니다.");
    }

    @Test
    void aRejectedBizReqWhose요구내용WasEmptiedIsNotResubmitted() {
        long id = create(writer, ItemType.BIZ_REQ, Map.of("name", "반려 후 비운 요구사항", "biz", biz, "fields.content", "처음에는 적었습니다."));
        TestSession s = session(writer);
        assertThat(act(s, id, Action.SUBMIT).status()).isEqualTo(200);
        Map<String, Object> reject = new HashMap<>(Map.of("action", "REJECT", "text", "내용을 다시 쓰세요.", "seenStatus", "제출"));
        assertThat(session(ba).post("/api/items/" + id + "/flow", reject).status()).isEqualTo(200);
        edit(writer, id, "fields.content", null);

        TestResponse r = act(s, id, Action.RESUBMIT);
        assertThat(r.status()).isEqualTo(409);
        assertThat(r.json().path("message").asString()).isEqualTo("필수 항목이 비어 있습니다: 요구 내용");
        assertThat(items.get(id).status()).isEqualTo("반려");
    }

    @Test
    void aBaReqWithAnEmpty요구사항IsNotSentForConfirmation() {
        long bizReq = create(writer, ItemType.BIZ_REQ, Map.of("name", "확인받을 요구사항", "biz", biz, "fields.content", "확인받을 내용입니다."));
        long baReq = create(ba, ItemType.BA_REQ, Map.of("name", "분석한 요구사항", "biz", biz));
        links.add(admin, LinkType.REFINES, bizReq, baReq, Map.of());
        TestSession s = session(ba);

        assertThat(refusalOf(s.get("/api/items/" + baReq + "/flow"), Action.REQUEST_CONFIRM)).isEqualTo("필수 항목이 비어 있습니다: 요구사항");
        TestResponse r = act(s, baReq, Action.REQUEST_CONFIRM);
        assertThat(r.status()).isEqualTo(409);
        assertThat(missing(r)).containsExactly("fields.content");

        edit(ba, baReq, "fields.content", "분석한 내용입니다.");
        assertThat(act(s, baReq, Action.REQUEST_CONFIRM).status()).isEqualTo(200);
        assertThat(items.get(baReq).status()).isEqualTo("확인요청");
    }
}
