package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import tools.jackson.databind.JsonNode;

class UserLookupTest extends IntegrationTest {

    @Autowired ProjectService projects;
    @Autowired ItemService items;
    @Autowired UserDirectory directory;

    /** A user straight in the table: names and the active flag under the test's control. */
    private long insertUser(String login, String displayName, boolean active) {
        return jdbc.sql("""
                insert into app_user (login, display_name, department, password_hash, role, active, must_change_password)
                values (?, ?, '조회팀', 'x', 'BA', ?, false) returning id""")
                .param(login).param(displayName).param(active).query(Long.class).single();
    }

    private static JsonNode byId(JsonNode list, long id) {
        for (JsonNode u : list) if (u.path("id").asLong() == id) return u;
        return null;
    }

    private static int indexOf(JsonNode list, long id) {
        for (int i = 0; i < list.size(); i++) if (list.get(i).path("id").asLong() == id) return i;
        return -1;
    }

    @Test
    void viewerListsEveryUserByNameIncludingInactiveOnes() {
        String tok = uniqueLogin().substring(1, 9);
        long b = insertUser("lb" + tok, "zz-b " + tok, true);
        long a = insertUser("la" + tok, "zz-a " + tok, false);

        TestResponse r = user(Role.VIEWER).get("/api/users");
        assertThat(r.status()).isEqualTo(200);
        JsonNode inactive = byId(r.json(), a);
        assertThat(inactive).isNotNull();
        assertThat(inactive.path("login").asString()).isEqualTo("la" + tok);
        assertThat(inactive.path("displayName").asString()).isEqualTo("zz-a " + tok);
        assertThat(inactive.path("department").asString()).isEqualTo("조회팀");
        assertThat(inactive.path("active").asBoolean()).isFalse();
        List<String> names = new ArrayList<>();
        inactive.propertyNames().forEach(names::add);
        assertThat(names).containsExactlyInAnyOrder("id", "login", "displayName", "department", "active");
        assertThat(byId(r.json(), b).path("active").asBoolean()).isTrue();
        assertThat(indexOf(r.json(), a)).isLessThan(indexOf(r.json(), b)); // ordered by displayName
    }

    @Test
    void qMatchesLoginOrNameIgnoringCaseAmongActiveUsersOnly() {
        String tok = uniqueLogin().substring(1, 9);
        long byLogin = insertUser("Q" + tok + "x", "검색 하나", true);
        long byName = insertUser("q2" + uniqueLogin(), "이름 " + tok.toUpperCase(), true);
        long gone = insertUser("q3" + tok, "퇴사자", false);

        TestResponse r = user(Role.VIEWER).get("/api/users?q=" + tok.toUpperCase());
        assertThat(r.status()).isEqualTo(200);
        assertThat(byId(r.json(), byLogin)).isNotNull();
        assertThat(byId(r.json(), byName)).isNotNull();
        assertThat(byId(r.json(), gone)).isNull();
        for (JsonNode u : r.json()) assertThat(u.path("active").asBoolean()).isTrue();
    }

    @Test
    void forAnItemWhoWroteOnItComesFirst_thenThePeopleOfItsBiz_thenTheRestByName() {
        String tok = uniqueLogin().substring(1, 9);
        long p = projects.createProject("U" + UUID.randomUUID().toString().substring(0, 8), "사람 찾기", null);
        long ul = projects.createBiz(p, "UL", "찾기").id();
        long um = projects.createBiz(p, "UM", "다른 업무").id();
        long rest = insertUser("a" + tok, "가 " + tok, true);
        long sameBiz = insertUser("b" + tok, "나 " + tok, true);
        long wrote = insertUser("c" + tok, "다 " + tok, true);
        long otherBiz = insertUser("d" + tok, "라 " + tok, true);
        projects.assignBiz(sameBiz, Set.of(ul));
        projects.assignBiz(otherBiz, Set.of(um));
        long admin = jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
        long item = items.apply(directory.principal(admin), p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null,
                Map.of("name", "화면", "biz", "UL"))), List.of(), List.of(), List.of(), List.of())).createdIds().getFirst();
        long thread = jdbc.sql("insert into comment_thread (project_id, item_id, created_by) values (?, ?, ?) returning id")
                .param(p).param(item).param(wrote).query(Long.class).single();
        jdbc.sql("insert into comment (thread_id, author_id, body) values (?, ?, '봐 주세요')").param(thread).param(wrote).update();

        TestResponse ranked = user(Role.VIEWER).get("/api/users?q=" + tok + "&item=" + item);
        assertThat(ranked.status()).isEqualTo(200);
        assertThat(ids(ranked.json())).containsExactly(wrote, sameBiz, rest, otherBiz);
        assertThat(ids(user(Role.VIEWER).get("/api/users?q=" + tok).json())).as("without an item, by name").containsExactly(rest, sameBiz, wrote, otherBiz);
    }

    @Test
    void whoImportedTheItemIsNotWhoWroteOnIt_whoWroteInItsDocumentIs() {
        String tok = uniqueLogin().substring(1, 9);
        long p = projects.createProject("U" + UUID.randomUUID().toString().substring(0, 8), "사람 찾기", null);
        long ul = projects.createBiz(p, "UL", "찾기").id();
        long sameBiz = insertUser("b" + tok, "나 " + tok, true);
        long commented = insertUser("c" + tok, "다 " + tok, true);
        long importer = insertUser("e" + tok, "마 " + tok, true);
        long docWriter = insertUser("f" + tok, "바 " + tok, true);
        projects.assignBiz(sameBiz, Set.of(ul));
        projects.assignBiz(importer, Set.of(ul));
        directory.invalidate(importer);
        BatchResult imported = items.applyImport(directory.principal(importer), p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null,
                Map.of("name", "가져온 화면", "biz", "UL"))), List.of(), List.of(), List.of(), List.of()));
        long item = imported.createdIds().getFirst();
        jdbc.sql("insert into import_batch (batch_id, project_id, user_id, at) values (?, ?, ?, now())").param(imported.batchId()).param(p)
                .param(importer).update();
        long thread = jdbc.sql("insert into comment_thread (project_id, item_id, created_by) values (?, ?, ?) returning id")
                .param(p).param(item).param(commented).query(Long.class).single();
        jdbc.sql("insert into comment (thread_id, author_id, body) values (?, ?, '봐 주세요')").param(thread).param(commented).update();
        jdbc.sql("insert into doc (item_id) values (?)").param(item).update();
        jdbc.sql("insert into doc_update (item_id, seq, data, user_id, at) values (?, 1, '\\x00'::bytea, ?, now())").param(item).param(docWriter).update();

        TestResponse ranked = user(Role.VIEWER).get("/api/users?q=" + tok + "&item=" + item);
        assertThat(ids(ranked.json())).as("the importer ranks as one of the 업무's people").containsExactly(commented, docWriter, sameBiz, importer);
    }

    private static List<Long> ids(JsonNode list) {
        List<Long> out = new ArrayList<>();
        list.forEach(u -> out.add(u.path("id").asLong()));
        return out;
    }

    @Test
    void askLeavesOutWhoOnlyReads_theAtPickerStillFindsThem() {
        String tok = uniqueLogin().substring(1, 9);
        long writer = insertUser("w" + tok, "가 " + tok, true);
        long reader = insertUser("r" + tok, "나 " + tok, true);
        jdbc.sql("update app_user set role = 'VIEWER' where id = ?").param(reader).update();

        assertThat(ids(user(Role.BA).get("/api/users?q=" + tok + "&ask=true").json())).as("whom a 확인요청 may ask").containsExactly(writer);
        assertThat(ids(user(Role.BA).get("/api/users?q=" + tok).json())).as("whom a comment may name").containsExactly(writer, reader);
    }

    @Test
    void qReturnsAtMostTwenty() {
        String tok = uniqueLogin().substring(1, 9);
        for (int i = 0; i < 25; i++) insertUser("m" + i + "x" + tok, "다수 " + tok + " " + i, true);
        TestResponse r = user(Role.VIEWER).get("/api/users?q=" + tok);
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json()).hasSize(20);
    }

    @Test
    void signInIsRequired() {
        assertThat(anon().get("/api/users").status()).isEqualTo(401);
        assertThat(anon().get("/api/users?q=a").status()).isEqualTo(401);
    }
}
