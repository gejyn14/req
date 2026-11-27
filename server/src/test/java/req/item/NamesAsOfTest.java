package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * F1: an old version of a document names its items and people as they were then. The chips' reads take {@code at}: an
 * item's code, name and status at that time from its history, and a person's name from the renames on record.
 */
class NamesAsOfTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal admin;
    private TestSession api;
    private long p;
    private long biz;

    @BeforeEach
    void project() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        api = admin();
        p = projects.createProject("N" + UUID.randomUUID().toString().substring(0, 8), "그때 이름", null);
        biz = projects.createBiz(p, "NA", "업무 가").id();
    }

    private long create(String name) {
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, new HashMap<>(Map.of("name", name, "biz", biz)))),
                List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void edit(long id, String field, Object value) {
        var r = items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
    }

    private Map<Long, JsonNode> refs(String query) {
        Map<Long, JsonNode> out = new HashMap<>();
        var r = api.get("/api/projects/" + p + "/items/refs?" + query);
        assertThat(r.status()).as("%s", r.json()).isEqualTo(200);
        for (JsonNode n : r.json()) out.put(n.path("id").asLong(), n);
        return out;
    }

    @Test
    void anItemChipOfAnOldVersionTakesTheCodeNameAndStatusItHadThen() {
        long renamed = create("주문 조회");
        long deleted = create("지운 화면");
        clock.advance(Duration.ofMinutes(5));
        Instant then = clock.instant();
        clock.advance(Duration.ofMinutes(5));
        edit(renamed, "name", "주문 내역 조회");
        edit(renamed, "status", "검토중");
        long later = create("나중 화면");
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(deleted), List.of(), List.of()));

        String ids = "ids=" + renamed + "," + deleted + "," + later;
        Map<Long, JsonNode> now = refs(ids);
        assertThat(now.get(renamed).path("name").asString()).isEqualTo("주문 내역 조회");
        assertThat(now).as("live items only").doesNotContainKey(deleted);

        Map<Long, JsonNode> old = refs(ids + "&at=" + then);
        assertThat(old.get(renamed).path("name").asString()).isEqualTo("주문 조회");
        assertThat(old.get(renamed).path("code").asString()).isEqualTo(now.get(renamed).path("code").asString());
        assertThat(old.get(renamed).path("status").asString()).isEqualTo("작성중");
        assertThat(old.get(deleted).path("name").asString()).as("deleted since, there then").isEqualTo("지운 화면");
        assertThat(old).as("made since: not there then").doesNotContainKey(later);
    }

    @Test
    void aPersonChipOfAnOldVersionTakesTheNameOnRecordThen() {
        String login = uniqueLogin();
        createUser(login, Role.BA);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        String kept = uniqueLogin();
        createUser(kept, Role.BA);
        long keptId = jdbc.sql("select id from app_user where login = ?").param(kept).query(Long.class).single();
        clock.advance(Duration.ofMinutes(5));
        Instant before = clock.instant();
        clock.advance(Duration.ofMinutes(5));
        assertThat(api.patch("/api/admin/users/" + id, Map.of("displayName", "김하나")).status()).isEqualTo(200);
        clock.advance(Duration.ofMinutes(5));
        Instant between = clock.instant();
        clock.advance(Duration.ofMinutes(5));
        assertThat(api.patch("/api/admin/users/" + id, Map.of("displayName", "김하나 (퇴사)")).status()).isEqualTo(200);

        Map<Long, String> at = names(between);
        assertThat(at.get(id)).as("the rename on record before then").isEqualTo("김하나");
        assertThat(at.get(keptId)).as("never renamed: today's name was the name then").isEqualTo("이름 " + kept);
        assertThat(names(before)).as("renamed only since: the name then is not on record, the chip's own label stands").doesNotContainKey(id);
    }

    private Map<Long, String> names(Instant at) {
        var r = api.get("/api/users/names?at=" + at);
        assertThat(r.status()).as("%s", r.json()).isEqualTo(200);
        Map<Long, String> out = new HashMap<>();
        for (JsonNode n : r.json()) out.put(n.path("id").asLong(), n.path("name").asString());
        return out;
    }
}
