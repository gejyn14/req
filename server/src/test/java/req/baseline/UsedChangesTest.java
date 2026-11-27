package req.baseline;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.FieldEdit;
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

/**
 * 쓰는 것 변경 (F1, re-walk 5): the 프로그램 list says, row by row, how many of the 화면, 테이블 and 인터페이스 a program uses
 * changed since the 설계 확정 기준선, so a 개발자 sees a table's column change on their own row.
 */
class UsedChangesTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired LinkService links;
    @Autowired BaselineService baselines;

    private UserPrincipal admin;
    private TestSession api;
    private long p;
    private long biz;
    private long program;
    private long other;
    private long screen;
    private long table;
    private long column;
    private long iface;
    private long shared;

    /** program uses table (one column), iface and shared, and screen uses program; other uses shared. */
    @BeforeEach
    void project() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        api = admin();
        p = projects.createProject("U" + UUID.randomUUID().toString().substring(0, 8), "쓰는 것 변경", null);
        biz = projects.createBiz(p, "UA", "업무 가").id();
        program = create(ItemType.PROGRAM, "조회 프로그램");
        other = create(ItemType.PROGRAM, "다른 프로그램");
        screen = create(ItemType.SCREEN, "조회 화면");
        table = create(ItemType.TABLE, "계좌");
        column = child(table, "계좌번호");
        iface = create(ItemType.INTERFACE, "대외 조회");
        shared = create(ItemType.TABLE, "공통 코드");
        links.add(admin, LinkType.USES, program, table, Map.of());
        links.add(admin, LinkType.USES, program, iface, Map.of());
        links.add(admin, LinkType.USES, program, shared, Map.of());
        links.add(admin, LinkType.USES, screen, program, Map.of());
        links.add(admin, LinkType.USES, other, shared, Map.of());
    }

    private long create(ItemType type, String name) {
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, Map.of("name", name, "biz", biz))), List.of(), List.of(),
                List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private long child(long parent, String name) {
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.TABLE_COLUMN, parent, null, Map.of("name", name))), List.of(),
                List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void edit(long id, String field, Object value) {
        var r = items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
    }

    private long stage(String name) {
        return baselines.stages(p).stream().filter(s -> s.name().equals(name)).findFirst().orElseThrow().id();
    }

    private Map<Long, Integer> counts(JsonNode r) {
        Map<Long, Integer> out = new HashMap<>();
        r.path("counts").properties().forEach(e -> out.put(Long.parseLong(e.getKey()), e.getValue().asInt()));
        return out;
    }

    private JsonNode used(Long against) {
        TestResponse r = api.get("/api/projects/" + p + "/baselines/used-changes" + (against == null ? "" : "?against=" + against));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    @Test
    void eachProgramCountsWhatItUsesThatChangedSinceTheNewest설계확정_notALinkAnotherProgramGained() {
        assertThat(used(null).path("baseline").isNull()).as("no 설계 확정 기준선 yet").isTrue();
        baselines.create(admin, p, "현행", stage("현행 확정"), null);
        long design = baselines.create(admin, p, "설계", stage("설계 확정"), null).id();

        edit(column, "name", "계좌 번호");
        edit(screen, "name", "계좌 조회 화면");
        links.add(admin, LinkType.USES, create(ItemType.PROGRAM, "새 프로그램"), shared, Map.of());
        long added = create(ItemType.TABLE, "새 테이블");
        links.add(admin, LinkType.USES, other, added, Map.of());

        JsonNode now = used(null);
        assertThat(now.path("baseline").path("id").asLong()).as("the newest 설계 확정, not the 현행").isEqualTo(design);
        assertThat(counts(now)).as("program: its table's column and the screen calling it; other: the table added since")
                .containsExactlyInAnyOrderEntriesOf(Map.of(program, 2, other, 1));

        long later = baselines.create(admin, p, "현행 다시", stage("현행 확정"), null).id();
        edit(iface, "name", "대외 조회 V2");
        assertThat(counts(used(later))).as("against the one picked").containsExactlyInAnyOrderEntriesOf(Map.of(program, 1));
    }
}
