package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.meta.ItemType;

/**
 * Link columns in an Excel import (F22): a link cell is the item's whole set of that column's links, an empty one is not
 * given, the preview counts adds and removes, and an unknown code is a row error with its reason.
 */
class ImportLinksTest extends ImportFixture {

    private static final String REQS = "link:REQ_ITEM:in";

    @Autowired XlsxExporter exporter;

    private long b1;
    private long b2;
    private long b3;
    private long s1;

    @BeforeEach
    void setUp() {
        setUpProject();
        b1 = create(ItemType.BA_REQ, Map.of("name", "한도 조회"));
        b2 = create(ItemType.BA_REQ, Map.of("name", "한도 변경"));
        b3 = create(ItemType.BA_REQ, Map.of("name", "한도 승인"));
        s1 = create(ItemType.SCREEN, Map.of("code", "KL0110", "name", "한도 화면"));
        link(b1, s1);
        link(b2, s1);
    }

    @Test
    void theAppsOwnExportComesBackAsNothingToDo() throws IOException {
        long s2 = create(ItemType.SCREEN, Map.of("code", "KL0120", "name", "빈 화면"));
        var out = new ByteArrayOutputStream();
        exporter.write(out, new ExportSpec(project, ItemType.SCREEN, List.of(s1, s2), List.of("code", "name", REQS), Map.of()), admin);
        ImportUpload up = imports.upload(admin, project, ItemType.SCREEN, file(out.toByteArray()));
        assertThat(up.suggested().mapping()).contains(map(2, REQS));

        ImportPreview p = imports.preview(admin, up.importId(), up.suggested());
        assertThat(actions(p)).containsExactly("SKIP", "SKIP");
        assertThat(p.summary()).isEqualTo(new ImportPreview.Summary(0, 0, 2, 0, 0, 0));
    }

    @Test
    void a산출물ColumnMapsByItsHeaderAndByTheHeaderItHadBefore() {
        for (String header : List.of("산출물", "반영 항목")) {
            ImportUpload up = imports.upload(admin, project, ItemType.BA_REQ, file(xlsx(row("요구사항명", header), row("한도 조회", "KL0110"))));
            assertThat(up.suggested().mapping()).as(header).contains(map(1, "link:REQ_ITEM:out"));
        }
    }

    @Test
    void aWorkbookExportedWhileTheGoalWas원장목표StillMaps() {
        ImportUpload goals = imports.upload(admin, project, ItemType.GOAL, file(xlsx(row("목표ID", "목표명"), row("GOAL-1", "한도 개선"))));
        assertThat(goals.suggested().mapping()).contains(map(0, "code"), map(1, "name"));
        ImportUpload reqs = imports.upload(admin, project, ItemType.BIZ_REQ, file(xlsx(row("요구사항명", "원장 목표"), row("한도 조회", "GOAL-1"))));
        assertThat(reqs.suggested().mapping()).contains(map(1, "link:GOAL_REQ:in"));
    }

    @Test
    void thePreviewCountsAddsAndRemovesByRowAndTheCommitMakesThem() {
        UUID id = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "관련 요구사항"),
                row("KL0110", "한도 화면", code(b2) + "\n" + code(b3)),
                row("KL0130", "새 화면", code(b1))));
        ImportRequest r = req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, REQS));
        ImportPreview p = imports.preview(admin, id, r);
        assertThat(actions(p)).containsExactly("UPDATE", "CREATE");
        ImportPreview.Row changed = rowAt(p, 2);
        assertThat(changed.linksAdded()).isEqualTo(1);
        assertThat(changed.linksRemoved()).isEqualTo(1);
        assertThat(changed.changes()).containsExactly(Map.entry(REQS, List.of(code(b1) + ", " + code(b2), code(b2) + ", " + code(b3))));
        ImportPreview.Row made = rowAt(p, 3);
        assertThat(made.linksAdded()).isEqualTo(1);
        assertThat(made.changes()).containsEntry(REQS, Arrays.asList(null, code(b1)));
        assertThat(p.summary()).isEqualTo(new ImportPreview.Summary(1, 1, 0, 0, 2, 1));

        ImportResult res = imports.commit(admin, id, r);
        assertThat(res.summary()).isEqualTo(new ImportPreview.Summary(1, 1, 0, 0, 2, 1));
        assertThat(linked(s1)).containsExactlyInAnyOrder(b2, b3);
        assertThat(linked(byCode(ItemType.SCREEN, "KL0130").id())).containsExactly(b1);
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and field = 'link.REQ_ITEM'").param(s1).query(Long.class).single())
                .isEqualTo(2);
    }

    @Test
    void anEmptyLinkCellLeavesTheLinksAlone() {
        UUID id = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "관련 요구사항"), row("KL0110", "한도 화면 2", null)));
        ImportRequest r = req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, REQS));
        ImportPreview p = imports.preview(admin, id, r);
        assertThat(rowAt(p, 2).changes()).containsOnlyKeys("name");
        imports.commit(admin, id, r);
        assertThat(linked(s1)).containsExactlyInAnyOrder(b1, b2);
    }

    @Test
    void anUnknownCodeIsARowErrorWithItsReasonAndGoesToTheErrorFile() {
        UUID id = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "관련 요구사항"),
                row("KL0110", "한도 화면 3", code(b1) + ", REQ-B-79999"),
                row("KL0140", "다른 화면", null)));
        ImportRequest r = req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, REQS));
        ImportPreview p = imports.preview(admin, id, r);
        assertThat(actions(p)).containsExactly("ERROR", "CREATE");
        assertThat(rowAt(p, 2).errors()).singleElement().satisfies(e -> {
            assertThat(e.target()).isEqualTo(REQS);
            assertThat(e.code()).isEqualTo("UNKNOWN_CODE");
            assertThat(e.message()).isEqualTo("REQ-B-79999는 이 프로젝트에 없습니다.");
        });

        ImportResult res = imports.commit(admin, id, r);
        assertThat(res.errors()).extracting(ImportPreview.Row::rowNum).containsExactly(2);
        assertThat(res.errorFile()).isNotNull();
        assertThat(byCode(ItemType.SCREEN, "KL0110").name()).isEqualTo("한도 화면");
        assertThat(linked(s1)).containsExactlyInAnyOrder(b1, b2);
        assertThat(byCode(ItemType.SCREEN, "KL0140")).isNotNull();
    }

    @Test
    void aLinkColumnTheTypeHasNotIsABadMapping() {
        UUID id = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "현업 요구사항"), row("KL0110", "x")));
        ImportRequest r = req(ItemType.SCREEN, map(0, "code"), map(1, "link:REFINES:in"));
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> imports.preview(admin, id, r))
                .hasMessageContaining("이 목록에 없는 연결 열입니다");
    }

    private String code(long id) {
        return items.get(id).code();
    }

    private void link(long ba, long screen) {
        jdbc.sql("insert into link (project_id, link_type, from_id, to_id, attrs, created_by) values (?, 'REQ_ITEM', ?, ?, '{}'::jsonb, ?)")
                .param(project).param(ba).param(screen).param(admin.id()).update();
    }

    private List<Long> linked(long screen) {
        return jdbc.sql("select from_id from link where link_type = 'REQ_ITEM' and to_id = ? order by from_id").param(screen).query(Long.class).list();
    }
}
