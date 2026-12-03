package req.item;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.FieldType;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.FieldDef;
import req.template.RichText;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

@RecordApplicationEvents
class ItemServiceTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired HistoryService history;
    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired PlatformTransactionManager txManager;
    @Autowired ApplicationEvents events;

    // ---- helpers

    private UserPrincipal adminUser() {
        return directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
    }

    private long newProject() {
        return projects.createProject("P" + UUID.randomUUID().toString().substring(0, 8), "테스트", null);
    }

    private long bootstrapProject() {
        return jdbc.sql("select min(id) from project").query(Long.class).single();
    }

    /** The 업무 with the code, created when missing (like IntegrationTest.user does). */
    private long biz(long project, String code) {
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))
                on conflict (project_id, code) do nothing""").param(project).param(code).param(code).param(project).update();
        return jdbc.sql("select id from biz where project_id = ? and code = ?").param(project).param(code).query(Long.class).single();
    }

    private static String unique() {
        return "T" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
    }

    private static Batch creates(NewItem... n) {
        return new Batch(List.of(n), List.of(), List.of(), List.of(), List.of());
    }

    private static Batch edits(FieldEdit... e) {
        return new Batch(List.of(), List.of(e), List.of(), List.of(), List.of());
    }

    private static NewItem item(ItemType type, Map<String, Object> values) {
        return new NewItem(type, null, null, values);
    }

    private long create(UserPrincipal u, long p, ItemType type, Map<String, Object> values) {
        BatchResult r = items.apply(u, p, creates(item(type, values)));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private long createChild(UserPrincipal u, long p, ItemType type, long parent, Map<String, Object> values) {
        BatchResult r = items.apply(u, p, creates(new NewItem(type, parent, null, values)));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private long idOf(TestSession s) {
        return s.get("/api/auth/me").json().path("id").asLong();
    }

    private static Map<String, Object> editBody(long itemId, String field, Object value) {
        var e = new HashMap<String, Object>();
        e.put("itemId", itemId);
        e.put("field", field);
        e.put("value", value);
        return Map.of("edits", List.of(e));
    }

    // ---- codes

    @Test
    void autoCodes() {
        long p = newProject();
        BatchResult r = items.apply(adminUser(), p, creates(item(ItemType.BA_REQ, Map.of()), item(ItemType.BA_REQ, Map.of("code", " "))));
        assertThat(r.rejected()).isEmpty();
        assertThat(r.changed()).extracting(ItemDto::code).containsExactly("REQ-B-0001", "REQ-B-0002");
        assertThat(r.createdIds()).doesNotContainNull().hasSize(2);
    }

    @Test
    void autoCodeSkipsManualCode() {
        long p = newProject();
        create(adminUser(), p, ItemType.BA_REQ, Map.of("code", "REQ-B-0001"));
        assertThat(items.get(create(adminUser(), p, ItemType.BA_REQ, Map.of())).code()).isEqualTo("REQ-B-0002");
    }

    @Test
    void codeUniquePerTypeNotProject() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        create(admin, p, ItemType.SCREEN, Map.of("code", "AC0110"));
        create(admin, p, ItemType.PROGRAM, Map.of("code", "AC0110"));
        BatchResult r = items.apply(admin, p, creates(item(ItemType.SCREEN, Map.of("code", "AC0110"))));
        assertThat(r.createdIds()).hasSize(1).first().isNull();
        assertThat(r.rejected()).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo("DUPLICATE_CODE");
            assertThat(x.createIndex()).isZero();
            assertThat(x.field()).isEqualTo("code");
        });
        assertThat(r.changed()).isEmpty();
    }

    @Test
    void duplicateInsideOneBatchRejectsTheSecond() {
        long p = newProject();
        BatchResult r = items.apply(adminUser(), p, creates(item(ItemType.SCREEN, Map.of("code", "X1", "name", "하나")),
                item(ItemType.SCREEN, Map.of("code", "X1", "name", "둘")), item(ItemType.SCREEN, Map.of("code", "X2"))));
        assertThat(r.createdIds().get(0)).isNotNull();
        assertThat(r.createdIds().get(1)).isNull();
        assertThat(r.createdIds().get(2)).isNotNull();
        assertThat(r.rejected()).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo("DUPLICATE_CODE");
            assertThat(x.createIndex()).isEqualTo(1);
        });
        long first = r.createdIds().get(0);
        BatchResult e = items.apply(adminUser(), p, edits(new FieldEdit(r.createdIds().get(2), "code", "X1")));
        assertThat(e.rejected()).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo("DUPLICATE_CODE");
            assertThat(x.itemId()).isEqualTo(r.createdIds().get(2));
            assertThat(x.field()).isEqualTo("code");
        });
        assertThat(items.get(first).name()).isEqualTo("하나");
    }

    @Test
    void childCodeUniquePerParent() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long s1 = create(admin, p, ItemType.SCREEN, Map.of("code", "S1"));
        long s2 = create(admin, p, ItemType.SCREEN, Map.of("code", "S2"));
        BatchResult ok = items.apply(admin, p, creates(new NewItem(ItemType.SCREEN_IO, s1, null, Map.of("code", "ACCT_NO")),
                new NewItem(ItemType.SCREEN_IO, s2, null, Map.of("code", "ACCT_NO"))));
        assertThat(ok.rejected()).isEmpty();
        assertThat(ok.changed()).extracting(ItemDto::parentId).containsExactly(s1, s2);
        BatchResult dup = items.apply(admin, p, creates(new NewItem(ItemType.SCREEN_IO, s1, null, Map.of("code", "ACCT_NO"))));
        assertThat(dup.rejected()).singleElement().satisfies(x -> assertThat(x.code()).isEqualTo("DUPLICATE_CODE"));
        assertThat(items.list(p, ItemType.SCREEN_IO, s1)).hasSize(1);
        assertThat(items.list(p, ItemType.SCREEN_IO, null)).hasSize(2);
    }

    @Test
    void childNeedsParentOfTheRightType() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long prog = create(admin, p, ItemType.PROGRAM, Map.of());
        BatchResult r = items.apply(admin, p, creates(new NewItem(ItemType.SCREEN_IO, prog, null, Map.of()),
                new NewItem(ItemType.SCREEN_IO, null, null, Map.of()), new NewItem(ItemType.SCREEN, prog, null, Map.of())));
        assertThat(r.createdIds()).containsOnlyNulls();
        assertThat(r.rejected()).extracting(Rejection::code).containsOnly("INVALID_PARENT");
    }

    // ---- cells

    @Test
    void invalidCellRejectedOthersApplied() {
        long p = newProject();
        long id = create(adminUser(), p, ItemType.SCREEN, Map.of("name", "옛 이름"));
        BatchResult r = items.apply(adminUser(), p,
                edits(new FieldEdit(id, "name", "새 이름"), new FieldEdit(id, "fields.screen_type", "검색")));
        assertThat(r.changed()).singleElement().satisfies(d -> assertThat(d.name()).isEqualTo("새 이름"));
        assertThat(r.rejected()).singleElement().satisfies(x -> {
            assertThat(x.itemId()).isEqualTo(id);
            assertThat(x.field()).isEqualTo("fields.screen_type");
            assertThat(x.code()).isEqualTo("INVALID_CHOICE");
            assertThat(x.createIndex()).isNull();
        });
    }

    @Test
    void createWithBadCellStillCreates() {
        long p = newProject();
        BatchResult r = items.apply(adminUser(), p, creates(item(ItemType.SCREEN,
                Map.of("name", "화면", "fields.screen_type", "검색", "fields.content", "내용", "nope", "x"))));
        assertThat(r.createdIds().get(0)).isNotNull();
        assertThat(r.rejected()).extracting(Rejection::field).containsExactlyInAnyOrder("fields.screen_type", "nope");
        assertThat(r.rejected()).extracting(Rejection::createIndex).containsOnly(0);
        ItemDto d = items.get(r.createdIds().get(0));
        assertThat(d.name()).isEqualTo("화면");
        assertThat(d.fields()).isEqualTo(Map.of("content", "내용"));
        assertThat(d.origin()).isEqualTo("CURRENT");
        assertThat(d.status()).isEqualTo("작성중");
    }

    @Test
    void unknownFieldsRejected() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long mg = biz(p, "MG");
        long ac = biz(p, "AC");
        FieldDef mgOnly = templates.addField(admin, p, ItemType.SCREEN, "결재", FieldType.TEXT, Map.of(), false, mg);
        long acItem = create(admin, p, ItemType.SCREEN, Map.of("biz", "AC"));
        long mgItem = create(admin, p, ItemType.SCREEN, Map.of("biz", "MG"));
        long child = createChild(admin, p, ItemType.SCREEN_IO, acItem, Map.of());
        assertThat(items.get(acItem).bizId()).isEqualTo(ac);
        BatchResult r = items.apply(admin, p, edits(new FieldEdit(acItem, "fields." + mgOnly.key(), "x"),
                new FieldEdit(acItem, "fields.nope", "x"), new FieldEdit(acItem, "bogus", "x"), new FieldEdit(child, "status", "x"),
                new FieldEdit(mgItem, "fields." + mgOnly.key(), "승인")));
        assertThat(r.rejected()).extracting(Rejection::code).containsOnly("UNKNOWN_FIELD");
        assertThat(r.rejected()).hasSize(4);
        assertThat(items.get(mgItem).fields()).containsEntry(mgOnly.key(), "승인");
    }

    @Test
    void idsAcceptedForReferenceCells() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long mg = biz(p, "MG");
        long sys = projects.createSystem(p, "WINGS+" + unique()).id();
        long id = create(admin, p, ItemType.SCREEN, Map.of());
        BatchResult r = items.apply(admin, p, edits(new FieldEdit(id, "biz", mg), new FieldEdit(id, "system", sys),
                new FieldEdit(id, "owner", admin.id()), new FieldEdit(id, "origin", "신규")));
        assertThat(r.rejected()).isEmpty();
        ItemDto d = items.get(id);
        assertThat(d.bizId()).isEqualTo(mg);
        assertThat(d.systemId()).isEqualTo(sys);
        assertThat(d.ownerId()).isEqualTo(admin.id());
        assertThat(d.origin()).isEqualTo("NEW");
        items.apply(admin, p, edits(new FieldEdit(id, "origin", "")));
        assertThat(items.get(id).origin()).isEqualTo("CURRENT");
        int rows = history.list(id).size();
        items.apply(admin, p, edits(new FieldEdit(id, "origin", " ")));
        assertThat(history.list(id)).hasSize(rows); // blank 구분 on a 현행 item changes nothing
        BatchResult bad = items.apply(admin, p, edits(new FieldEdit(id, "biz", 999_999_999L), new FieldEdit(id, "owner", 999_999_999L)));
        assertThat(bad.rejected()).extracting(Rejection::code).containsExactly("UNKNOWN_BIZ", "UNKNOWN_USER");
    }

    @Test
    void itemRefResolvesLiveTopLevelCode() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        FieldDef ref = templates.addField(admin, p, ItemType.SCREEN, "주 프로그램", FieldType.ITEM_REF, Map.of("refType", "PROGRAM"), false, null);
        long prog = create(admin, p, ItemType.PROGRAM, Map.of("code", "PGM1"));
        long screen = create(admin, p, ItemType.SCREEN, Map.of("fields." + ref.key(), "PGM1"));
        assertThat(((Number) items.get(screen).fields().get(ref.key())).longValue()).isEqualTo(prog);
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(prog), List.of(), List.of()));
        BatchResult r = items.apply(admin, p, edits(new FieldEdit(screen, "fields." + ref.key(), "PGM1")));
        assertThat(r.rejected()).singleElement().satisfies(x -> assertThat(x.code()).isEqualTo("UNKNOWN_ITEM"));
    }

    // ---- permissions

    @Test
    void viewerEditRejectedForbidden() {
        long p = bootstrapProject();
        long id = create(adminUser(), p, ItemType.SCREEN, Map.of("code", unique(), "name", "그대로"));
        TestResponse res = user(Role.VIEWER).post("/api/projects/" + p + "/batch", editBody(id, "name", "바꿈"));
        assertThat(res.status()).isEqualTo(200);
        assertThat(res.json().path("rejected").get(0).path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(res.json().path("changed").size()).isZero();
        assertThat(items.get(id).name()).isEqualTo("그대로");
    }

    @Test
    void baOutsideBizRejected() {
        long p = bootstrapProject();
        TestSession ba1 = user(Role.BA, "MG");
        biz(p, "AC");
        long acItem = create(adminUser(), p, ItemType.SCREEN, Map.of("code", unique(), "biz", "AC"));
        long mgItem = create(adminUser(), p, ItemType.SCREEN, Map.of("code", unique(), "biz", "MG"));
        TestResponse no = ba1.post("/api/projects/" + p + "/batch", editBody(acItem, "name", "x"));
        assertThat(no.json().path("rejected").get(0).path("code").asString()).isEqualTo("FORBIDDEN");
        TestResponse yes = ba1.post("/api/projects/" + p + "/batch", editBody(mgItem, "name", "x"));
        assertThat(yes.json().path("rejected").size()).isZero();
        assertThat(yes.json().path("changed").get(0).path("name").asString()).isEqualTo("x");
        // moving an item into an 업무 the BA does not have is refused too
        TestResponse away = ba1.post("/api/projects/" + p + "/batch", editBody(mgItem, "biz", "AC"));
        assertThat(away.json().path("rejected").get(0).path("code").asString()).isEqualTo("FORBIDDEN");
    }

    /** Spec §6.3: what a 현업 wrote is kept exactly as written. A BA triages it; the text, its files and the item stay. */
    @Test
    void baTriagesAnothersBizReqButKeepsItAsWritten() {
        long p = bootstrapProject();
        long sys = projects.createSystem(p, "WINGS+" + unique()).id();
        UserPrincipal ba = directory.principal(idOf(user(Role.BA, "MG", "AC")));
        long ac = biz(p, "AC");
        UserPrincipal business = directory.principal(idOf(user(Role.BUSINESS)));
        long theirs = create(business, p, ItemType.BIZ_REQ, Map.of("name", "현업이 쓴 그대로", "biz", "MG", "fields.content", "원문"));

        BatchResult rewrite = items.apply(ba, p, edits(new FieldEdit(theirs, "name", "BA 가 고침"), new FieldEdit(theirs, "code", unique()),
                new FieldEdit(theirs, "origin", "신규"), new FieldEdit(theirs, "fields.content", "BA 가 고침")));
        assertThat(rewrite.rejected()).extracting(Rejection::field, Rejection::code).containsExactly(tuple("name", "FORBIDDEN"),
                tuple("code", "FORBIDDEN"), tuple("origin", "FORBIDDEN"), tuple("fields.content", "FORBIDDEN"));
        assertThat(rewrite.changed()).isEmpty();
        BatchResult delete = items.apply(ba, p, new Batch(List.of(), List.of(), List.of(theirs), List.of(), List.of()));
        assertThat(delete.rejected()).extracting(Rejection::itemId, Rejection::code).containsExactly(tuple(theirs, "FORBIDDEN"));
        ItemDto kept = items.get(theirs);
        assertThat(kept.name()).isEqualTo("현업이 쓴 그대로");
        assertThat(RichText.textOf(kept.fields().get("content"))).isEqualTo("원문");
        assertThat(items.list(p, ItemType.BIZ_REQ, null)).extracting(ItemDto::id).contains(theirs);

        long other = idOf(user(Role.BA, "MG"));
        BatchResult triage = items.apply(ba, p, edits(new FieldEdit(theirs, "owner", other),
                new FieldEdit(theirs, "system", sys), new FieldEdit(theirs, "biz", ac)));
        assertThat(triage.rejected()).isEmpty();
        ItemDto triaged = items.get(theirs);
        assertThat(triaged.ownerIds()).containsExactly(other);
        assertThat(triaged.systemId()).isEqualTo(sys);
        assertThat(triaged.bizId()).isEqualTo(ac);

        // 되돌리기 is an edit like any other: the 현업's own change of the text stays theirs to undo
        items.apply(business, p, edits(new FieldEdit(theirs, "name", "현업이 다시 씀")));
        long rename = history.list(theirs).stream().filter(h -> "name".equals(h.field())).reduce((a, b) -> b).orElseThrow().id();
        assertThat(history.restoreField(ba, rename).rejected()).extracting(Rejection::code).containsExactly("FORBIDDEN");
        assertThat(items.get(theirs).name()).isEqualTo("현업이 다시 씀");

        // one the BA wrote follows the old rule; ADMIN keeps every right
        long mine = create(ba, p, ItemType.BIZ_REQ, Map.of("name", "BA 가 쓴 것", "biz", "MG"));
        assertThat(items.apply(ba, p, edits(new FieldEdit(mine, "name", "BA 가 고침"), new FieldEdit(mine, "fields.content", "내용")))
                .rejected()).isEmpty();
        assertThat(items.apply(ba, p, new Batch(List.of(), List.of(), List.of(mine), List.of(), List.of())).rejected()).isEmpty();
        assertThat(items.apply(adminUser(), p, edits(new FieldEdit(theirs, "name", "관리자가 고침"))).rejected()).isEmpty();

        // made one of its 담당자, the BA rewrites it too
        assertThat(items.apply(ba, p, edits(new FieldEdit(theirs, "owner", List.of(other, ba.id())))).rejected()).isEmpty();
        assertThat(items.apply(ba, p, edits(new FieldEdit(theirs, "name", "담당자가 고침"))).rejected()).isEmpty();
    }

    @Test
    void createDefaultsToFirstAssignedBiz() {
        long p = newProject();
        long first = biz(p, "B1");
        long second = biz(p, "B2");
        TestSession ba = user(Role.BA);
        long baId = idOf(ba);
        projects.assignBiz(baId, Set.of(second, first));
        UserPrincipal baUser = directory.principal(baId);
        ItemDto made = items.get(create(baUser, p, ItemType.SCREEN, Map.of()));
        assertThat(made.bizId()).isEqualTo(first);
        assertThat(items.get(create(baUser, p, ItemType.GOAL, Map.of())).bizId()).isNull();

        UserPrincipal lonely = directory.principal(idOf(user(Role.BA)));
        BatchResult r = items.apply(lonely, p, creates(item(ItemType.SCREEN, Map.of())));
        assertThat(r.rejected()).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo("FORBIDDEN");
            assertThat(x.message()).isEqualTo("담당 업무가 없습니다");
        });
        assertThat(items.get(create(adminUser(), p, ItemType.SCREEN, Map.of())).bizId()).isNull();
        // 현업 edit their own 현업 요구사항 whatever the 업무, so one without 업무 still creates (업무 left empty)
        UserPrincipal business = directory.principal(idOf(user(Role.BUSINESS)));
        assertThat(items.get(create(business, p, ItemType.BIZ_REQ, Map.of())).bizId()).isNull();
        UserPrincipal viewer = directory.principal(idOf(user(Role.VIEWER)));
        assertThat(items.apply(viewer, p, creates(item(ItemType.SCREEN, Map.of()))).rejected())
                .singleElement().satisfies(x -> assertThat(x.message()).isEqualTo("권한이 없습니다. 이 업무를 맡은 사람이나 관리자에게 부탁하세요."));
    }

    // ---- 업무 and children

    @Test
    void childFollowsParentBiz() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long ac = biz(p, "AC");
        long mg = biz(p, "MG");
        long parent = create(admin, p, ItemType.SCREEN, Map.of("biz", "AC"));
        long child = createChild(admin, p, ItemType.SCREEN_IO, parent, Map.of("biz", "MG"));
        assertThat(items.get(child).bizId()).isEqualTo(ac);
        BatchResult r = items.apply(admin, p, edits(new FieldEdit(parent, "biz", "MG")));
        assertThat(r.rejected()).isEmpty();
        assertThat(r.changed()).extracting(ItemDto::id).containsExactly(parent, child);
        assertThat(items.get(child).bizId()).isEqualTo(mg);
        assertThat(history.list(child)).extracting(HistoryEntry::op, HistoryEntry::field).containsExactly(
                org.assertj.core.groups.Tuple.tuple("CREATE", null), org.assertj.core.groups.Tuple.tuple("UPDATE", "biz"));
        BatchResult direct = items.apply(admin, p, edits(new FieldEdit(child, "biz", "AC")));
        assertThat(direct.rejected()).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo("FORBIDDEN");
            assertThat(x.field()).isEqualTo("biz");
        });
        assertThat(items.get(child).bizId()).isEqualTo(mg);
    }

    // ---- history, delete, restore

    @Test
    void historyRowsPerChange() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long id = create(admin, p, ItemType.SCREEN, Map.of("name", "처음"));
        items.apply(admin, p, edits(new FieldEdit(id, "name", "둘째")));
        clock.advance(BatchRun.EDIT_WINDOW.plusSeconds(1)); // within it, the same person's edit of the field folds into one row
        items.apply(admin, p, edits(new FieldEdit(id, "name", "셋째")));
        items.apply(admin, p, edits(new FieldEdit(id, "name", "셋째"))); // unchanged: no row
        List<HistoryEntry> h = history.list(id);
        assertThat(h).extracting(HistoryEntry::op).containsExactly("CREATE", "UPDATE", "UPDATE");
        assertThat(h.get(1).field()).isEqualTo("name");
        assertThat(h.get(1).oldValue()).isEqualTo("처음");
        assertThat(h.get(1).newValue()).isEqualTo("둘째");
        assertThat(h.get(2).oldValue()).isEqualTo("둘째");
        assertThat(h.get(2).newValue()).isEqualTo("셋째");
        assertThat(h.get(2).changedBy()).isEqualTo(admin.id());
        assertThat(h.get(1).batchId()).isNotEqualTo(h.get(2).batchId());
        assertThat(items.get(id).version()).isEqualTo(3);
    }

    @Test
    void softDeleteAndRestore() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long id = create(admin, p, ItemType.SCREEN, Map.of());
        String key = items.get(id).sortKey();
        BatchResult del = items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of()));
        assertThat(del.deleted()).extracting(ItemDto::id).containsExactly(id);
        assertThat(items.list(p, ItemType.SCREEN, null)).extracting(ItemDto::id).doesNotContain(id);
        TestResponse trash = admin().get("/api/projects/" + p + "/items?type=SCREEN&deleted=true");
        assertThat(trash.status()).isEqualTo(200);
        assertThat(ids(trash.json().path("items"))).containsExactly(id);
        assertThat(history.list(id)).extracting(HistoryEntry::op).last().isEqualTo("DELETE");

        BatchResult res = items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(id), List.of()));
        assertThat(res.changed()).extracting(ItemDto::id).containsExactly(id);
        assertThat(items.list(p, ItemType.SCREEN, null)).extracting(ItemDto::id).contains(id);
        assertThat(items.get(id).sortKey()).isEqualTo(key);
        assertThat(history.list(id)).extracting(HistoryEntry::op).last().isEqualTo("RESTORE");
        TestResponse live = admin().get("/api/projects/" + p + "/items?type=SCREEN");
        assertThat(ids(live.json().path("items"))).containsExactly(id);
        assertThat(live.json().path("templateVersion").asInt()).isPositive();
        assertThat(live.json().path("links").isArray()).isTrue();
        assertThat(live.json().path("commentCounts").isObject()).isTrue();
    }

    @Test
    void restoreMovesOffASortKeyTakenMeanwhile() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        create(admin, p, ItemType.SCREEN, Map.of("code", "A"));
        create(admin, p, ItemType.SCREEN, Map.of("code", "B"));
        long last = create(admin, p, ItemType.SCREEN, Map.of("code", "C"));
        String oldKey = items.get(last).sortKey();
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(last), List.of(), List.of()));
        long appended = create(admin, p, ItemType.SCREEN, Map.of("code", "D"));
        assertThat(items.get(appended).sortKey()).isEqualTo(oldKey); // the freed key was reused

        BatchResult r = items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(last), List.of()));
        assertThat(r.rejected()).isEmpty();
        List<ItemDto> live = items.list(p, ItemType.SCREEN, null);
        assertThat(live).extracting(ItemDto::sortKey).doesNotHaveDuplicates();
        assertThat(live).extracting(ItemDto::code).containsExactly("A", "B", "D", "C");
        assertThat(items.get(last).sortKey()).isGreaterThan(items.get(appended).sortKey());
        assertThat(history.list(last)).extracting(HistoryEntry::op).endsWith("RESTORE", "MOVE");
        assertThat(history.list(last)).last().satisfies(h -> {
            assertThat(h.oldValue()).isEqualTo(oldKey);
            assertThat(h.newValue()).isEqualTo(items.get(last).sortKey());
        });
    }

    @Test
    void deletingParentDeletesChildrenAndRestoreBringsThemBack() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long parent = create(admin, p, ItemType.SCREEN, Map.of());
        long kept = createChild(admin, p, ItemType.SCREEN_IO, parent, Map.of());
        long gone = createChild(admin, p, ItemType.SCREEN_IO, parent, Map.of());
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(gone), List.of(), List.of()));
        BatchResult del = items.apply(admin, p, new Batch(List.of(), List.of(), List.of(parent), List.of(), List.of()));
        assertThat(del.deleted()).extracting(ItemDto::id).containsExactly(parent, kept);
        assertThat(items.list(p, ItemType.SCREEN_IO, parent)).isEmpty();
        BatchResult orphan = items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(kept), List.of()));
        assertThat(orphan.rejected()).singleElement().satisfies(x -> assertThat(x.code()).isEqualTo("INVALID_PARENT"));
        BatchResult res = items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(parent), List.of()));
        assertThat(res.changed()).extracting(ItemDto::id).containsExactly(parent, kept);
        assertThat(items.list(p, ItemType.SCREEN_IO, parent)).extracting(ItemDto::id).containsExactly(kept);
    }

    @Test
    void restoreAfterCodeReusedIsRejected() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long old = create(admin, p, ItemType.SCREEN, Map.of("code", "AC0110"));
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(old), List.of(), List.of()));
        long reused = create(admin, p, ItemType.SCREEN, Map.of("code", "AC0110"));
        BatchResult r = items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(old), List.of()));
        assertThat(r.rejected()).singleElement().satisfies(x -> {
            assertThat(x.code()).isEqualTo("DUPLICATE_CODE");
            assertThat(x.itemId()).isEqualTo(old);
        });
        assertThat(items.listDeleted(p, ItemType.SCREEN, null)).extracting(ItemDto::id).containsExactly(old);
        assertThat(items.list(p, ItemType.SCREEN, null)).extracting(ItemDto::id).containsExactly(reused);
    }

    // ---- refs (ITEM_REF cells, link targets)

    @Test
    void refsGiveCodeAndNameOfLiveItemsOfTheProject() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long screen = create(admin, p, ItemType.SCREEN, Map.of("code", "S1", "name", "화면 하나"));
        long prog = create(admin, p, ItemType.PROGRAM, Map.of("code", "PGM1"));
        long child = createChild(admin, p, ItemType.SCREEN_IO, screen, Map.of("code", "ACCT_NO", "name", "계좌번호"));
        long gone = create(admin, p, ItemType.SCREEN, Map.of("code", "S2"));
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(gone), List.of(), List.of()));
        long elsewhere = create(admin, newProject(), ItemType.SCREEN, Map.of("code", "S3"));

        TestSession viewer = user(Role.VIEWER);
        TestResponse r = viewer.get("/api/projects/" + p + "/items/refs?ids=" + screen + "," + prog + "," + child + "," + gone + ","
                + elsewhere + ",999999999");
        assertThat(r.status()).isEqualTo(200);
        var byId = new HashMap<Long, JsonNode>();
        r.json().forEach(n -> byId.put(n.path("id").asLong(), n));
        assertThat(byId.keySet()).containsExactlyInAnyOrder(screen, prog, child);
        assertThat(byId.get(screen).path("type").asString()).isEqualTo("SCREEN");
        assertThat(byId.get(screen).path("code").asString()).isEqualTo("S1");
        assertThat(byId.get(screen).path("name").asString()).isEqualTo("화면 하나");
        assertThat(byId.get(child).path("code").asString()).isEqualTo("ACCT_NO");
        assertThat(byId.get(prog).path("name").asString("")).isEmpty();

        assertThat(viewer.get("/api/projects/" + p + "/items/refs?ids=").json().size()).isZero();
        String many = String.join(",", java.util.stream.LongStream.rangeClosed(1, 501).mapToObj(Long::toString).toList());
        TestResponse tooMany = viewer.get("/api/projects/" + p + "/items/refs?ids=" + many);
        assertThat(tooMany.status()).isEqualTo(400);
        assertThat(tooMany.json().path("code").asString()).isEqualTo("INVALID_REQUEST");
        assertThat(viewer.get("/api/projects/" + p + "/items/refs?ids=1,x").status()).isEqualTo(400);
        assertThat(anon().get("/api/projects/" + p + "/items/refs?ids=" + screen).status()).isEqualTo(401);
    }

    // ---- search, order

    @Test
    void searchTextRecomputed() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long id = create(admin, p, ItemType.SCREEN, Map.of("code", "AC0110", "name", "Margin 화면"));
        items.apply(admin, p, edits(new FieldEdit(id, "fields.content", "대용증권 평가"), new FieldEdit(id, "fields.functions", List.of("조회", "등록"))));
        String text = jdbc.sql("select search_text from item where id = ?").param(id).query(String.class).single();
        assertThat(text).contains("ac0110", "margin 화면", "대용증권", "조회 등록");
    }

    @Test
    void sortKeysAppendInsertAndMove() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        long a = create(admin, p, ItemType.SCREEN, Map.of("code", "A"));
        long b = create(admin, p, ItemType.SCREEN, Map.of("code", "B"));
        long c = create(admin, p, ItemType.SCREEN, Map.of("code", "C"));
        BatchResult after = items.apply(admin, p, creates(new NewItem(ItemType.SCREEN, null, a, Map.of("code", "A1")),
                new NewItem(ItemType.SCREEN, null, a, Map.of("code", "A2"))));
        assertThat(after.rejected()).isEmpty();
        assertThat(codes(p)).containsExactly("A", "A1", "A2", "B", "C");
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(), List.of(new Move(c, null))));
        assertThat(codes(p)).containsExactly("C", "A", "A1", "A2", "B");
        BatchResult moved = items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(), List.of(new Move(a, b))));
        assertThat(codes(p)).containsExactly("C", "A1", "A2", "B", "A");
        assertThat(history.list(a)).extracting(HistoryEntry::op).last().isEqualTo("MOVE");
        assertThat(moved.changed()).singleElement().satisfies(d -> assertThat(d.id()).isEqualTo(a));
    }

    private List<String> codes(long p) {
        return items.list(p, ItemType.SCREEN, null).stream().map(ItemDto::code).toList();
    }

    private static List<Long> ids(JsonNode array) {
        var out = new ArrayList<Long>();
        array.forEach(n -> out.add(n.path("id").asLong()));
        return out;
    }

    // ---- limits, events, templates

    @Test
    void batchTooLarge() {
        long p = newProject();
        var many = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < 10_001; i++) many.add(Map.of("itemId", 1, "field", "name", "value", "x"));
        TestResponse r = admin().post("/api/projects/" + p + "/batch", Map.of("edits", many));
        assertThat(r.status()).isEqualTo(413);
        assertThat(r.json().path("code").asString()).isEqualTo("BATCH_TOO_LARGE");
        var edits = new ArrayList<FieldEdit>();
        for (int i = 0; i < 10_001; i++) edits.add(new FieldEdit(-1, "name", "x"));
        BatchResult imported = items.applyImport(adminUser(), p, new Batch(List.of(), edits, List.of(), List.of(), List.of()));
        assertThat(imported.rejected()).hasSize(10_001);
    }

    @Test
    void eventPublishedAfterCommit() {
        long p = newProject();
        UserPrincipal admin = adminUser();
        var tx = new TransactionTemplate(txManager);
        BatchResult r = tx.execute(s -> {
            BatchResult inner = items.apply(admin, p, creates(item(ItemType.SCREEN, Map.of())));
            assertThat(events.stream(ItemsChangedEvent.class).filter(e -> e.projectId() == p)).isEmpty();
            return inner;
        });
        assertThat(events.stream(ItemsChangedEvent.class).filter(e -> e.projectId() == p)).singleElement().satisfies(e -> {
            assertThat(e.userId()).isEqualTo(admin.id());
            assertThat(e.result().batchId()).isEqualTo(r.batchId());
        });
        items.apply(admin, p, edits(new FieldEdit(r.createdIds().get(0), "name", "")));
        assertThat(events.stream(ItemsChangedEvent.class).filter(e -> e.projectId() == p)).hasSize(1); // nothing changed
    }

    @Test
    void changeTypeInUseIs409() {
        long p = newProject();
        create(adminUser(), p, ItemType.SCREEN, Map.of("fields.job_no", "0101"));
        TestSession admin = admin();
        String base = "/api/admin/projects/" + p + "/templates/SCREEN/fields/";
        TestResponse inUse = admin.post(base + "job_no/type", Map.of("fieldType", "NUMBER"));
        assertThat(inUse.status()).isEqualTo(409);
        assertThat(inUse.json().path("code").asString()).isEqualTo("FIELD_IN_USE");
        int v = templates.resolve(p, ItemType.SCREEN, null).version();
        TestResponse ok = admin.post(base + "menu_path/type", Map.of("fieldType", "NUMBER"));
        assertThat(ok.status()).isEqualTo(200);
        assertThat(ok.json().path("type").asString()).isEqualTo("NUMBER");
        assertThat(templates.resolve(p, ItemType.SCREEN, null).version()).isEqualTo(v + 1);
        assertThat(templates.resolve(p, ItemType.SCREEN, null).fields()).filteredOn(f -> f.key().equals("menu_path"))
                .singleElement().satisfies(f -> assertThat(f.type()).isEqualTo(FieldType.NUMBER));
        assertThat(user(Role.BA).post(base + "content/type", Map.of("fieldType", "TEXT")).status()).isEqualTo(403);
    }
}
