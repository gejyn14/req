package req.item;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;

class HistoryServiceTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired HistoryService history;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal adminUser() {
        return directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
    }

    private long newProject() {
        return projects.createProject("H" + UUID.randomUUID().toString().substring(0, 8), "이력", null);
    }

    private long createNamed(UserPrincipal u, long p, String name) {
        BatchResult r = items.apply(u, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, Map.of("name", name))),
                List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private BatchResult rename(UserPrincipal u, long p, long id, String name) {
        return items.apply(u, p, new Batch(List.of(), List.of(new FieldEdit(id, "name", name)), List.of(), List.of(), List.of()));
    }

    @Test
    void asOfReturnsPastValues() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        Instant t0 = clock.instant();
        long id = createNamed(admin, p, "x");
        clock.advance(Duration.ofSeconds(10));
        rename(admin, p, id, "y");
        items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, "fields.content", "나중")), List.of(), List.of(),
                List.of(new Move(id, null))));

        ItemDto past = history.asOf(id, t0.plusSeconds(1));
        assertThat(past.name()).isEqualTo("x");
        assertThat(past.fields()).doesNotContainKey("content");
        assertThat(past.version()).isEqualTo(1);
        assertThat(past.updatedAt()).isCloseTo(t0, within(1, ChronoUnit.MILLIS));
        assertThat(history.asOf(id, clock.instant()).name()).isEqualTo("y");
        assertThat(history.asOf(id, clock.instant()).fields()).containsEntry("content", "나중");
        assertThatThrownBy(() -> history.asOf(id, t0.minusSeconds(1)))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.status().value()).isEqualTo(404));

        TestResponse rest = admin().get("/api/items/" + id + "/as-of?at=" + t0.plusSeconds(1));
        assertThat(rest.status()).isEqualTo(200);
        assertThat(rest.json().path("name").asString()).isEqualTo("x");
        assertThat(admin().get("/api/items/" + id + "/as-of?at=yesterday").status()).isEqualTo(400);
    }

    /**
     * W2c, D1: one person's edits of a field within BatchRun.EDIT_WINDOW fold into one row, and an edit back to the old
     * value takes the row away; the versions they made still count, so 이 시점 보기's version and the rows agree.
     */
    @Test
    void asOfCountsEveryVersionAFoldedRowStandsFor() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long id = createNamed(admin, p, "x");
        clock.advance(Duration.ofSeconds(10));
        Instant created = clock.instant();
        for (int i = 1; i <= 20; i++) {
            clock.advance(Duration.ofSeconds(5));
            assertThat(rename(admin, p, id, "y" + i).rejected()).isEmpty();
        }
        clock.advance(BatchRun.EDIT_WINDOW.plusSeconds(1));
        Instant renamed = clock.instant();
        clock.advance(Duration.ofSeconds(5));
        items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, "fields.content", "잠깐")), List.of(), List.of(), List.of()));
        clock.advance(Duration.ofSeconds(5));
        items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, "fields.content", null)), List.of(), List.of(), List.of()));

        assertThat(items.get(id).version()).isEqualTo(23);
        List<HistoryEntry> rows = history.list(id);
        assertThat(rows).extracting(HistoryEntry::op).containsExactly("CREATE", "UPDATE");
        assertThat(rows.stream().mapToInt(HistoryEntry::edits).sum()).as("the rows stand for every version").isEqualTo(23);
        assertThat(history.asOf(id, created).version()).as("before the 20 folded edits").isEqualTo(1);
        assertThat(history.asOf(id, created).name()).isEqualTo("x");
        assertThat(history.asOf(id, renamed).version()).as("the edit and its undo, gone from the rows, count with the row before").isEqualTo(23);
        assertThat(history.asOf(id, renamed).name()).isEqualTo("y20");
    }

    @Test
    void restoreFieldAppliesOldValue() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long id = createNamed(admin, p, "x");
        rename(admin, p, id, "y");
        HistoryEntry toY = history.list(id).stream().filter(h -> "y".equals(h.newValue())).findFirst().orElseThrow();
        assertThat(toY.changedByName()).isNotBlank();

        BatchResult r = history.restoreField(admin, toY.id());
        assertThat(r.rejected()).isEmpty();
        assertThat(items.get(id).name()).isEqualTo("x");
        List<HistoryEntry> after = history.list(id);
        assertThat(after).hasSize(3);
        assertThat(after.get(2).op()).isEqualTo("UPDATE");
        assertThat(after.get(2).oldValue()).isEqualTo("y");
        assertThat(after.get(2).newValue()).isEqualTo("x");

        TestSession viewer = user(Role.VIEWER);
        TestResponse denied = viewer.post("/api/history/" + toY.id() + "/restore", Map.of());
        assertThat(denied.status()).isEqualTo(200);
        assertThat(denied.json().path("rejected").get(0).path("code").asString()).isEqualTo("FORBIDDEN");
        TestResponse listed = viewer.get("/api/items/" + id + "/history");
        assertThat(listed.status()).isEqualTo(200);
        assertThat(listed.json().size()).isEqualTo(3);
        long createId = after.get(0).id();
        assertThat(admin().post("/api/history/" + createId + "/restore", Map.of()).status()).isEqualTo(400);
        assertThat(admin().get("/api/items/999999999").status()).isEqualTo(404);
    }
}
