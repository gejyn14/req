package req.search;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

class SearchServiceTest extends IntegrationTest {

    @Autowired SearchService search;
    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired TransactionTemplate tx;

    private UserPrincipal admin;
    private long p;
    private long bizId;
    /** Unique per test, so a search finds only what the test made. */
    private String tag;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        String bizCode = "S" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))""")
                .param(p).param(bizCode).param(bizCode).param(p).update();
        bizId = jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(bizCode).query(Long.class).single();
        tag = "zq" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
    }

    private long create(ItemType type, Long parent, String code, String name, Map<String, Object> extra) {
        Map<String, Object> values = new HashMap<>(extra);
        if (code != null) values.put("code", code);
        values.put("name", name);
        if (parent == null && type != ItemType.GOAL) values.put("biz", bizId);
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private long screen(String code, String name) {
        return create(ItemType.SCREEN, null, code, name, Map.of());
    }

    private void delete(long id) {
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of())).rejected()).isEmpty();
    }

    private List<Long> ids(SearchResult r) {
        return r.items().stream().map(h -> h.item().id()).toList();
    }

    private long comment(long itemId, String body) {
        TestResponse r = admin().post("/api/items/" + itemId + "/comments", Map.of("body", body));
        assertThat(r.status()).isEqualTo(200);
        return r.json().path("comments").get(0).path("id").asLong();
    }

    @Test
    void twoSyllableHangulSubstring() {
        long id = screen(null, tag + "통합화면조회");
        SearchResult r = search.search(p, "화면", Set.of(), 200);
        assertThat(ids(r)).contains(id);
        assertThat(r.items().stream().filter(h -> h.item().id() == id).findFirst().orElseThrow().snippet()).contains("화면");
    }

    @Test
    void threeSyllableUsesTrigramIndex() {
        long proj = seed50k();
        try {
            List<String> plan = tx.execute(st -> {
                jdbc.sql("set local enable_seqscan = off").update();
                return jdbc.sql("explain " + SearchRepository.itemSql(Set.of(), 50)).param(proj).param("%증거금%").param("증거금").param("증거금%")
                        .param("증거금").query(String.class).list();
            });
            assertThat(String.join("\n", plan)).contains("item_search");
        } finally {
            jdbc.sql("delete from item where project_id = ?").param(proj).update();
        }
    }

    /** 50,000 SCREEN items in a project of their own, analyzed; a few of them mention 증거금. */
    private long seed50k() {
        long proj = projects.createProject("SQ" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "검색성능", null);
        long uid = admin.id();
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, search_text, created_by, updated_by)
                select ?, 'SCREEN', 'PERF-' || n, '증권 주문 화면 ' || n || case when n % 5000 = 0 then ' 증거금' else '' end || ' 명세',
                  lpad(n::text, 8, '0'),
                  lower('perf-' || n || ' 증권 주문 화면 ' || n || case when n % 5000 = 0 then ' 증거금' else '' end || ' 명세 설명 ' || md5(n::text)), ?, ?
                from generate_series(1, 50000) n""").param(proj).param(uid).param(uid).update();
        jdbc.sql("analyze item").update();
        return proj;
    }

    @Test
    void aQueryTooManyItemsMatchPutsTheNearestNamesAfterTheCodeMatches_fewerAreRankedByCloseness() {
        long proj = projects.createProject("SM" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "많이 맞음", null);
        long uid = admin.id();
        try {
            // the closest text has the last code; every item holds 계좌별
            jdbc.sql("""
                    insert into item (project_id, item_type, code, name, sort_key, search_text, created_by, updated_by)
                    select ?, 'SCREEN', 'M-' || lpad(n::text, 5, '0'), case when n = ? then '계좌별' else '계좌별 거래 내역 조회 화면 ' || n end,
                      lpad(n::text, 8, '0'), lower('m-' || lpad(n::text, 5, '0') || ' ' || case when n = ? then '계좌별' else '계좌별 거래 내역 조회 화면 ' || n end),
                      ?, ?
                    from generate_series(1, ?) n""")
                    .param(proj).param(SearchService.SCORED_MATCHES + 1).param(SearchService.SCORED_MATCHES + 1).param(uid).param(uid)
                    .param(SearchService.SCORED_MATCHES + 1).update();
            jdbc.sql("analyze item").update();
            // F1: by code alone, the item named just 계좌별 was the last of 1,001
            assertThat(search.search(proj, "계좌별", Set.of(), 3, false).items()).extracting(h -> h.item().code())
                    .containsExactly("M-" + String.format("%05d", SearchService.SCORED_MATCHES + 1), "M-00001", "M-00002");
            assertThat(search.search(proj, "m-00500", Set.of(), 2, false).items().getFirst().item().code()).isEqualTo("M-00500");

            jdbc.sql("delete from item where project_id = ? and code <> ? and code > 'M-00010'").param(proj)
                    .param("M-" + String.format("%05d", SearchService.SCORED_MATCHES + 1)).update();
            assertThat(search.search(proj, "계좌별", Set.of(), 3, false).items().getFirst().item().code())
                    .isEqualTo("M-" + String.format("%05d", SearchService.SCORED_MATCHES + 1));
        } finally {
            jdbc.sql("delete from item where project_id = ?").param(proj).update();
        }
    }

    @Test
    void aShortCodeFindsTheCodeItsNumberIsPaddedIn_first() {
        String prefix = tag.toUpperCase() + "-";
        long nine = screen(prefix + "0009", "아홉");
        long ninety = screen(prefix + "0090", "아흔");
        long other = screen("X" + prefix + "9", "다른 코드에 " + prefix + "9가 든 이름");
        assertThat(ids(search.search(p, prefix + "9", Set.of(), 50))).as("exact once padded, then the text").containsExactly(nine, other);
        assertThat(ids(search.search(p, prefix.toLowerCase() + "90", Set.of(), 50))).containsExactly(ninety);
        assertThat(ids(search.search(p, prefix + "9", Set.of(ItemType.PROGRAM), 50))).as("only the types asked for").isEmpty();
    }

    @Test
    void wildcardsAreLiteral() {
        long pct = screen(null, tag + "100%달성");
        long plain = screen(null, tag + "100달성");
        assertThat(ids(search.search(p, tag + "100%", Set.of(), 50))).containsExactly(pct);
        assertThat(ids(search.search(p, tag + "100", Set.of(), 50))).containsExactlyInAnyOrder(pct, plain);
        assertThat(ids(search.search(p, tag + "_", Set.of(), 50))).isEmpty();
        assertThat(ids(search.search(p, "\\", Set.of(), 50))).doesNotContain(pct, plain);
    }

    @Test
    void exactCodeFirst() {
        String c = "AC" + tag.substring(2, 8).toUpperCase();
        long other = screen("X" + c + "Y", tag + "다른");
        long prefix = screen(c + "9", tag + "접두");
        long exact = screen(c, tag + "정확");
        // the trailing name word makes the other two match by text only
        assertThat(ids(search.search(p, c.toLowerCase(), Set.of(), 50))).containsExactly(exact, prefix, other);
    }

    @Test
    void deletedExcluded() {
        long gone = screen(null, tag + "삭제대상");
        long kept = screen(null, tag + "남는것");
        delete(gone);
        assertThat(ids(search.search(p, tag, Set.of(), 50))).containsExactly(kept);
    }

    @Test
    void childOfDeletedParentExcludedAndCarriesParentCode() {
        long parent = create(ItemType.ENTITY, null, "ENT" + tag, tag + "엔터티", Map.of());
        long child = create(ItemType.ENTITY_ATTR, parent, "A1", tag + "속성", Map.of());
        SearchResult r = search.search(p, tag + "속성", Set.of(), 50);
        assertThat(r.items()).hasSize(1);
        assertThat(r.items().get(0).item().id()).isEqualTo(child);
        assertThat(r.items().get(0).parentCode()).isEqualTo("ENT" + tag);
        delete(parent);
        assertThat(search.search(p, tag + "속성", Set.of(), 50).items()).isEmpty();
    }

    @Test
    void typesFilterAndLimit() {
        long s = screen(null, tag + "화면");
        long g = create(ItemType.GOAL, null, null, tag + "목표", Map.of());
        assertThat(ids(search.search(p, tag, Set.of(ItemType.GOAL), 50))).containsExactly(g);
        assertThat(ids(search.search(p, tag, Set.of(ItemType.SCREEN), 50))).containsExactly(s);
        assertThat(search.search(p, tag, Set.of(), 1).items()).hasSize(1);
        assertThat(search.search(p, tag, Set.of(), 100000).items()).hasSize(2);
    }

    @Test
    void emptyQueryReturnsNothing() {
        screen(null, tag);
        assertThat(search.search(p, "   ", Set.of(), 50).items()).isEmpty();
        assertThat(search.search(p, "   ", Set.of(), 50).comments()).isEmpty();
    }

    @Test
    void snippetComesFromTheMatchingFieldAndIsShort() {
        String longText = "가".repeat(200) + tag + "나".repeat(200);
        long id = create(ItemType.SCREEN, null, null, "이름", Map.of("fields.content", longText));
        List<ItemHitView> hits = search.search(p, tag, Set.of(), 50).items().stream().map(h -> new ItemHitView(h.item().id(), h.snippet())).toList();
        assertThat(hits).hasSize(1);
        String snippet = hits.get(0).snippet();
        assertThat(hits.get(0).id()).isEqualTo(id);
        assertThat(snippet).contains(tag).startsWith("…").endsWith("…");
        assertThat(snippet.length()).isLessThanOrEqualTo(122);
    }

    private record ItemHitView(long id, String snippet) {}

    @Test
    void commentsFound() {
        long item = screen(null, tag + "대상");
        long c = comment(item, "확인 부탁 " + tag + "쪽지 @[홍길동](user:" + admin.id() + ")");
        SearchResult r = search.search(p, tag + "쪽지", Set.of(), 50);
        assertThat(r.comments()).hasSize(1);
        CommentHit h = r.comments().get(0);
        assertThat(h.item().id()).isEqualTo(item);
        assertThat(h.snippet()).contains(tag + "쪽지").contains("@[홍길동](user:" + admin.id() + ")");
        assertThat(h.commentId()).isEqualTo(c);
        assertThat(h.threadId()).isPositive();
    }

    @Test
    void deletedCommentAndDeletedItemCommentsExcluded() {
        long item = screen(null, tag + "대상");
        long c = comment(item, tag + "삭제될말");
        assertThat(admin().delete("/api/comments/" + c, null).status()).isEqualTo(200);
        assertThat(search.search(p, tag + "삭제될말", Set.of(), 50).comments()).isEmpty();
        comment(item, tag + "남는말");
        assertThat(search.search(p, tag + "남는말", Set.of(), 50).comments()).hasSize(1);
        delete(item);
        assertThat(search.search(p, tag + "남는말", Set.of(), 50).comments()).isEmpty();
    }

    @Test
    void commentSnippetNeverCutsAMentionToken() {
        long item = screen(null, tag + "대상");
        String token = "@[" + "긴이름".repeat(10) + "](user:" + admin.id() + ")";
        comment(item, "가".repeat(100) + token + "나".repeat(10) + tag + "다".repeat(100));
        String snippet = search.search(p, tag, Set.of(), 50).comments().get(0).snippet();
        assertThat(snippet.length()).isLessThan(300);
        assertThat(snippet).contains(tag);
        if (snippet.contains("user:")) assertThat(snippet).contains(token);
        assertThat(snippet.replace(token, "")).doesNotContain("user:");
    }

    @Test
    void mentionTokensAreNotSearchable() {
        long item = screen(null, tag + "대상");
        String token = "@[" + tag + "홍길동](user:" + admin.id() + ")";
        long onlyMention = comment(item, token);
        assertThat(search.search(p, "user", Set.of(), 50).comments().stream().map(CommentHit::commentId)).doesNotContain(onlyMention);
        assertThat(search.search(p, "user:" + admin.id(), Set.of(), 50).comments().stream().map(CommentHit::commentId)).doesNotContain(onlyMention);
        // the name written inside the token is not what a reader sees
        assertThat(search.search(p, tag + "홍길동", Set.of(), 50).comments()).isEmpty();
    }

    @Test
    void itemTokensAreNotSearchableAndASnippetKeepsThemWhole() {
        long item = screen(null, tag + "대상");
        String token = "#[" + tag + "로그인 화면](item:" + item + ")";
        long only = comment(item, token);
        assertThat(search.search(p, "item:" + item, Set.of(), 50).comments().stream().map(CommentHit::commentId)).doesNotContain(only);
        assertThat(search.search(p, tag + "로그인", Set.of(), 50).comments()).isEmpty();

        String longToken = "#[" + "긴이름".repeat(10) + "](item:" + item + ")";
        comment(item, "가".repeat(100) + longToken + "나".repeat(10) + tag + "끝말" + "다".repeat(100));
        String snippet = search.search(p, tag + "끝말", Set.of(), 50).comments().get(0).snippet();
        if (snippet.contains("item:")) assertThat(snippet).contains(longToken);
        assertThat(snippet.replace(longToken, "")).doesNotContain("item:");
    }

    @Test
    void plainTextMatchInACommentWithMentionsKeepsASensibleSnippet() {
        long item = screen(null, tag + "대상");
        String token = "@[" + tag + "이름](user:" + admin.id() + ")";
        long c = comment(item, token + " " + "가".repeat(150) + " " + tag + "본문 " + token + " 끝");
        List<CommentHit> hits = search.search(p, tag + "본문", Set.of(), 50).comments();
        assertThat(hits).extracting(CommentHit::commentId).containsExactly(c);
        String snippet = hits.get(0).snippet();
        assertThat(snippet).contains(tag + "본문");
        assertThat(snippet.replace(token, "")).doesNotContain("user:").doesNotContain(tag + "이름");
        // a query that is both in a token and in the text anchors on the text
        long both = comment(item, "@[" + tag + "앵커](user:" + admin.id() + ") " + "나".repeat(200) + " " + tag + "앵커 뒤");
        assertThat(search.search(p, tag + "앵커", Set.of(), 50).comments().stream().filter(h -> h.commentId() == both).findFirst().orElseThrow().snippet())
                .contains("나 " + tag + "앵커").doesNotContain("user:");
    }

    @Test
    void commentSearchCanUseTheTrigramIndex() {
        long item = screen(null, tag + "대상");
        long thread = jdbc.sql("select thread_id from comment where id = ?").param(comment(item, "시작")).query(Long.class).single();
        jdbc.sql("""
                insert into comment (thread_id, author_id, body)
                select ?, ?, '메모 ' || n || ' ' || md5(n::text) || case when n % 3000 = 0 then ' 희귀어휘' else '' end from generate_series(1, 30000) n""").param(thread).param(admin.id()).update();
        try {
            // Statistics this plan depends on, gathered here rather than left to other tests:
            // - the thread table's (otherwise none, and the project's threads look like one);
            // - a vacuumed comment table (rolled-back comments left in the trigram index double its cost);
            // - search_body from every row, not a 30,000-row sample: a sampled histogram can put one of the 10 rare
            //   rows on a boundary, 303 rows by estimate, and the newest-first walk wins (11 of 300 ANALYZEs).
            // Autocommit, outside any transaction, as VACUUM requires.
            jdbc.sql("analyze comment_thread").update();
            jdbc.sql("alter table comment alter column search_body set statistics 1000").update();
            jdbc.sql("vacuum analyze comment").update();
            List<String> plan = tx.execute(st -> {
                jdbc.sql("set local enable_seqscan = off").update();
                return jdbc.sql("explain " + SearchRepository.commentSql(Set.of(), 50)).param(p).param("%희귀어휘%").query(String.class).list();
            });
            assertThat(String.join("\n", plan)).contains("comment_search");
        } finally {
            jdbc.sql("delete from comment where thread_id = ? and body like '메모 %'").param(thread).update();
            jdbc.sql("alter table comment alter column search_body set statistics -1").update();
        }
    }

    @Test
    void restEndpoint() {
        long id = screen("R" + tag, tag + "화면");
        TestSession s = user(req.auth.Role.VIEWER);
        TestResponse r = s.get("/api/projects/" + p + "/search?q=" + tag + "&types=SCREEN&limit=5");
        assertThat(r.status()).isEqualTo(200);
        JsonNode first = r.json().path("items").get(0);
        assertThat(first.path("item").path("id").asLong()).isEqualTo(id);
        assertThat(first.path("snippet").asString()).contains(tag);
        assertThat(s.get("/api/projects/" + p + "/search?q=" + tag + "&types=NOPE").json().path("code").asString()).isEqualTo("INVALID_TYPE");
        assertThat(s.get("/api/projects/" + p + "/search?q=" + tag + "&types=NOPE").status()).isEqualTo(400);
        assertThat(s.get("/api/projects/" + p + "/search?q=").json().path("items").size()).isZero();
        assertThat(anon().get("/api/projects/" + p + "/search?q=" + tag).status()).isEqualTo(401);
    }

    @Test
    void theTopBarAsksOnceForItsRequirementsFirstAndTheRest() {
        long a = screen("A" + tag, tag + " 화면 하나");
        long b = screen("B" + tag, tag + " 화면 둘");
        long wanted = create(ItemType.BIZ_REQ, null, null, tag + " 요구사항", Map.of());
        JsonNode r = user(req.auth.Role.VIEWER).get("/api/projects/" + p + "/search?q=" + tag + "&limit=2&lead=BIZ_REQ,BA_REQ&first=1").json();
        List<Long> found = r.path("items").valueStream().map(h -> h.path("item").path("id").asLong()).toList();
        assertThat(found.get(0)).isEqualTo(wanted);
        assertThat(found).doesNotHaveDuplicates().hasSize(3).contains(a, b);
        assertThat(r.path("documents").isArray()).isTrue();
        assertThat(r.path("documents").size()).isZero();
    }

    @Test
    void twoCharacterQueryOver50kItemsIsFast() {
        long proj = seed50k();
        try {
            search.search(proj, "명세", Set.of(), 50); // warm up
            long t0 = System.nanoTime();
            SearchResult all = search.search(proj, "명세", Set.of(), 50);
            long matchAllMs = (System.nanoTime() - t0) / 1_000_000;
            t0 = System.nanoTime();
            SearchResult rare = search.search(proj, "9z", Set.of(), 50);
            long rareMs = (System.nanoTime() - t0) / 1_000_000;
            t0 = System.nanoTime();
            SearchResult tri = search.search(proj, "perf-4999", Set.of(), 50);
            long triMs = (System.nanoTime() - t0) / 1_000_000;
            System.out.println("SEARCH-TIMING 50k items: 2-char matching all=" + matchAllMs + "ms (hits " + all.items().size() + "), 2-char rare="
                    + rareMs + "ms (hits " + rare.items().size() + "), 9-char prefix=" + triMs + "ms (hits " + tri.items().size() + ")");
            Set<ItemType> reqs = Set.of(ItemType.BIZ_REQ, ItemType.BA_REQ, ItemType.IT_REQ);
            t0 = System.nanoTime();
            SearchResult top = search.search(proj, "명세", Set.of(), 20, true, reqs, 5);
            long topMs = (System.nanoTime() - t0) / 1_000_000;
            System.out.println("SEARCH-TIMING 50k items: the top bar's one request (요구사항 first, then 20, comments)=" + topMs + "ms (hits " + top.items().size() + ")");
            assertThat(topMs).isLessThan(3000);
            assertThat(all.items()).hasSize(50);
            assertThat(matchAllMs).isLessThan(3000);
            assertThat(rareMs).isLessThan(3000);
        } finally {
            jdbc.sql("delete from item where project_id = ?").param(proj).update();
        }
    }
}
