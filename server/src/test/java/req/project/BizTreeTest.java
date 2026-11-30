package req.project;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** 업무 as a tree: an outline pasted in builds it, and an assignment, an added or hidden field and a filter hold below. */
class BizTreeTest extends IntegrationTest {

    @Autowired ProjectService projects;

    private long p;

    @BeforeEach
    void project() {
        p = projects.createProject("T" + UUID.randomUUID().toString().substring(0, 8), "업무 트리", null);
    }

    private static Map<String, Object> node(String name, Object... children) {
        return Map.of("name", name, "children", List.of(children));
    }

    /** code to (parent code, name), in the order the project lists them. */
    private List<String> tree() {
        Map<Long, String> codes = new java.util.HashMap<>();
        JsonNode all = admin().get("/api/projects/" + p + "/biz").json();
        for (JsonNode b : all) codes.put(b.path("id").asLong(), b.path("code").asString());
        List<String> out = new ArrayList<>();
        for (JsonNode b : all) {
            String parent = b.path("parentId").isNull() ? "-" : codes.get(b.path("parentId").asLong());
            out.add(parent + " > " + b.path("code").asString() + " " + b.path("name").asString());
        }
        return out;
    }

    private long id(String code) {
        return jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(code).query(Long.class).single();
    }

    private void assign(TestSession s, long... biz) {
        long user = s.get("/api/auth/me").json().path("id").asLong();
        assertThat(admin().put("/api/admin/users/" + user + "/biz", Map.of("bizIds", java.util.Arrays.stream(biz).boxed().toList())).status())
                .isEqualTo(200);
    }

    private TestResponse write(TestSession s, long biz) {
        return s.post("/api/projects/" + p + "/batch",
                Map.of("creates", List.of(Map.of("type", "BA_REQ", "values", Map.of("name", "명세", "biz", biz)))));
    }

    @Test
    void anOutlinePastedInBuildsTheTree_withCodesMadeFromTheParents() {
        TestResponse r = admin().post("/api/admin/projects/" + p + "/biz/tree", Map.of("nodes", List.of(
                node("증거금", node("통합증거금", node("증거금 산출"), node("증거금 징수")), node("위탁증거금")),
                Map.of("code", "FM", "name", "자금", "children", List.of()))));
        assertThat(r.status()).as("%s", r.json()).isEqualTo(200);
        assertThat(tree()).containsExactly(
                "- > B01 증거금", "B01 > B01-01 통합증거금", "B01-01 > B01-01-01 증거금 산출", "B01-01 > B01-01-02 증거금 징수",
                "B01 > B01-02 위탁증거금", "- > FM 자금");

        TestResponse first = admin().post("/api/admin/projects/" + p + "/biz", Map.of("name", "맨 앞", "parentId", id("B01"), "index", 0));
        assertThat(first.json().path("code").asString()).isEqualTo("B01-03");
        assertThat(tree()).containsSubsequence("- > B01 증거금", "B01 > B01-03 맨 앞", "B01 > B01-01 통합증거금");

        long moved = id("B01-02");
        assertThat(admin().post("/api/admin/projects/" + p + "/biz/" + moved + "/move", Map.of("parentId", id("FM"))).status()).isEqualTo(200);
        assertThat(tree()).endsWith("- > FM 자금", "FM > B01-02 위탁증거금");
        TestResponse loop = admin().post("/api/admin/projects/" + p + "/biz/" + id("B01") + "/move", Map.of("parentId", id("B01-01-01")));
        assertThat(loop.status()).isEqualTo(400);
        assertThat(admin().patch("/api/admin/projects/" + p + "/biz/" + id("B01-01"), Map.of("code", "B01-02")).status()).isEqualTo(409);
    }

    @Test
    void aBaHoldingTwo업무MovesOneUnderTheOther_butNotUnderOneTheyDoNotHold() {
        admin().post("/api/admin/projects/" + p + "/biz/tree", Map.of("nodes", List.of(node("증거금", node("통합증거금")), node("자금"), node("계좌"))));
        TestSession ba = user(Role.BA);
        assign(ba, id("B01"), id("B02"));
        assertThat(write(ba, id("B02")).json().path("rejected")).as("writes in either").isEmpty();
        assertThat(ba.post("/api/admin/projects/" + p + "/biz/" + id("B01-01") + "/move", Map.of("parentId", id("B02"))).status()).isEqualTo(200);
        assertThat(tree()).contains("B02 > B01-01 통합증거금");
        assertThat(ba.post("/api/admin/projects/" + p + "/biz/" + id("B01-01") + "/move", Map.of("parentId", id("B03"))).status()).isEqualTo(403);
    }

    @Test
    void anAssignmentHoldsForEvery업무Under_evenOneAddedLater() {
        admin().post("/api/admin/projects/" + p + "/biz/tree", Map.of("nodes", List.of(node("증거금", node("통합증거금", node("증거금 산출"))), node("자금"))));
        TestSession ba = user(Role.BA);
        assign(ba, id("B01"));
        long leaf = id("B01-01-01");
        assertThat(ba.get("/api/auth/me").json().path("bizIds").valueStream().map(JsonNode::asLong).toList())
                .containsExactlyInAnyOrder(id("B01"), id("B01-01"), leaf);
        TestResponse own = write(ba, leaf);
        assertThat(own.json().path("rejected")).as("%s", own.json()).isEmpty();
        TestResponse other = write(ba, id("B02"));
        assertThat(other.json().path("rejected")).as("not theirs").isNotEmpty();

        long later = admin().post("/api/admin/projects/" + p + "/biz", Map.of("name", "나중 업무", "parentId", leaf)).json().path("id").asLong();
        assertThat(write(ba, later).json().path("rejected")).as("the same session holds it at once").isEmpty();
        assertThat(ba.post("/api/admin/projects/" + p + "/biz", Map.of("name", "BA 하위", "parentId", leaf)).status()).isEqualTo(200);
        assertThat(ba.post("/api/admin/projects/" + p + "/biz", Map.of("name", "남의 하위", "parentId", id("B02"))).status()).isEqualTo(403);
        long own업무 = ba.post("/api/admin/projects/" + p + "/biz", Map.of("name", "옮길 업무", "parentId", id("B01"))).json().path("id").asLong();
        assertThat(ba.post("/api/admin/projects/" + p + "/biz/" + own업무 + "/move", Map.of("parentId", id("B01-01"))).status())
                .as("a BA moves a 업무 within the ones they hold").isEqualTo(200);
        assertThat(ba.post("/api/admin/projects/" + p + "/biz/" + own업무 + "/move", Map.of("parentId", id("B02"))).status()).isEqualTo(403);
    }

    @Test
    void aField업무AddsOrHidesHoldsUnderIt_andA업무FilterTakesThose업무Too() {
        admin().post("/api/admin/projects/" + p + "/biz/tree", Map.of("nodes", List.of(node("증거금", node("통합증거금", node("증거금 산출"))), node("자금"))));
        long top = id("B01");
        long leaf = id("B01-01-01");
        TestResponse added = admin().post("/api/projects/" + p + "/templates/BA_REQ/biz-fields?biz=" + top,
                Map.of("label", "증거금 구분", "type", "TEXT"));
        assertThat(added.status()).as("%s", added.json()).isEqualTo(200);
        String key = added.json().path("key").asString();
        String hidden = admin().get("/api/projects/" + p + "/templates/BA_REQ").json().path("fields").get(0).path("key").asString();
        assertThat(admin().put("/api/admin/projects/" + p + "/templates/BA_REQ/hidden", Map.of("bizId", top, "keys", List.of(hidden))).status())
                .isEqualTo(200);

        List<String> underTop = admin().get("/api/projects/" + p + "/templates/BA_REQ?biz=" + leaf).json().path("fields").valueStream()
                .map(f -> f.path("key").asString()).toList();
        assertThat(underTop).contains(key).doesNotContain(hidden);
        List<String> elsewhere = admin().get("/api/projects/" + p + "/templates/BA_REQ?biz=" + id("B02")).json().path("fields").valueStream()
                .map(f -> f.path("key").asString()).toList();
        assertThat(elsewhere).contains(hidden).doesNotContain(key);

        assertThat(write(admin(), leaf).json().path("rejected")).isEmpty();
        JsonNode status = admin().get("/api/projects/" + p + "/status?biz=" + top).json();
        assertThat(status.path("biz").valueStream().map(b -> b.path("id").asLong()).toList()).contains(top, leaf);
        assertThat(status.path("statuses").valueStream().anyMatch(s -> s.path("bizId").asLong() == leaf)).isTrue();
    }
}
