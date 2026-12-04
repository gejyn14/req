package req.excel;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.common.ApiException;
import req.meta.FieldType;
import req.meta.ItemType;
import req.template.FieldDef;

/** The Java mirror of web/src/grid/columns.ts: the same keys, the same labels. */
class ExportColumnsTest {

    private static FieldDef f(String key, String label, FieldType t, Long biz) {
        return new FieldDef(key, label, t, Map.of(), false, biz);
    }

    private static Map<String, String> labels(ItemType type, boolean statuses, FieldDef... fields) {
        var out = new LinkedHashMap<String, String>();
        ExportColumns.available(type, List.of(fields), statuses).forEach((k, c) -> out.put(k, c.label()));
        return out;
    }

    @Test
    void screenKeysAndLabelsAsTheClientBuildsThem() {
        var l = labels(ItemType.SCREEN, true, f("screen_type", "화면유형", FieldType.SELECT, null), f("functions", "기능 구분", FieldType.MULTI_SELECT, null),
                f("extra", "추가 열", FieldType.TEXT, 7L));
        // the order of buildColumns: row number, code, name, 업무, 현행 시스템, 구분, 담당자, 상태, fields, links, counts (a 현행 분석 type: its two)
        assertThat(l.keySet()).containsExactly("rowNum", "code", "name", "biz", "system", "originLabel", "owner", "status",
                "fields.screen_type", "fields.functions", "fields.extra", "link:REQ_ITEM:in", "link:USES:out", "link:TESTS:out",
                "count:attachments", "count:comments", "count:impact", "count:ai", "count:proposals");
        assertThat(l).containsEntry("rowNum", "#").containsEntry("code", "화면ID").containsEntry("name", "화면명").containsEntry("biz", "업무")
                .containsEntry("system", "현행 시스템").containsEntry("originLabel", "구분").containsEntry("owner", "담당자")
                .containsEntry("status", "상태").containsEntry("fields.screen_type", "화면유형").containsEntry("fields.extra", "추가 열")
                .containsEntry("link:REQ_ITEM:in", "관련 요구사항").containsEntry("link:USES:out", "사용").containsEntry("link:TESTS:out", "단위테스트")
                .containsEntry("count:attachments", "첨부").containsEntry("count:comments", "댓글").containsEntry("count:impact", "영향")
                .containsEntry("count:ai", "AI 검토 전").containsEntry("count:proposals", "제안");
    }

    @Test
    void linkColumnsFollowTheDirectionsTheTypeTakesPartIn() {
        // PROGRAM is both ends of USES (사용 / 사용처), and the target of the REQ_ITEM and USES from SCREEN
        assertThat(labels(ItemType.PROGRAM, true)).containsEntry("link:USES:out", "사용").containsEntry("link:USES:in", "사용처")
                .containsEntry("link:REQ_ITEM:in", "관련 요구사항").containsEntry("link:TESTS:out", "단위테스트");
        // an undirected link type has the one column for both directions
        var entity = labels(ItemType.ENTITY, true);
        assertThat(entity).containsEntry("link:ERD_REL:out", "관계").containsEntry("link:MAPS:out", "물리 테이블").doesNotContainKey("link:ERD_REL:in");
        assertThat(labels(ItemType.TABLE, true)).containsEntry("link:MAPS:in", "논리 엔터티");
        assertThat(labels(ItemType.GOAL, true)).containsEntry("link:GOAL_REQ:out", "현업 요구사항");
        assertThat(labels(ItemType.BIZ_REQ, true)).containsEntry("link:GOAL_REQ:in", "RFP 요구사항").containsEntry("link:REFINES:out", "BA 요구사항");
    }

    @Test
    void childListsHaveTheirParentAndTheirOwnCodeLabels() {
        var io = labels(ItemType.SCREEN_IO, false);
        assertThat(io).containsEntry("code", "항목ID").containsEntry("name", "항목명").containsEntry("parent", "화면ID")
                .doesNotContainKey("status");
        assertThat(io.keySet()).containsSubsequence("rowNum", "code", "name", "parent", "biz");
        assertThat(labels(ItemType.TABLE_COLUMN, false)).containsEntry("code", "컬럼 물리명").containsEntry("name", "컬럼 논리명")
                .containsEntry("parent", "테이블 물리명");
        assertThat(labels(ItemType.ENTITY_ATTR, false)).containsEntry("code", "속성ID").containsEntry("parent", "엔터티ID");
    }

    @Test
    void requirementsHaveNoOriginLabelAndNamedCodeLabels() {
        var ba = labels(ItemType.BA_REQ, true);
        assertThat(ba).doesNotContainKey("originLabel").containsEntry("code", "요구사항ID").containsEntry("name", "요구사항명");
        assertThat(labels(ItemType.GOAL, true)).containsEntry("code", "RFP 요구사항ID");
        assertThat(labels(ItemType.TABLE, true)).containsEntry("code", "테이블 물리명").containsEntry("name", "테이블 논리명");
        assertThat(labels(ItemType.UNIT_TEST, true)).containsEntry("code", "케이스ID").containsEntry("name", "케이스명");
        assertThat(labels(ItemType.PROGRAM, true)).containsEntry("code", "프로그램ID").containsEntry("name", "프로그램명");
    }

    @Test
    void unknownKeysAreInvalidColumns() {
        var avail = ExportColumns.available(ItemType.SCREEN, List.of(f("a", "가", FieldType.TEXT, null)), true);
        for (String bad : List.of("nope", "fields.zzz", "link:USES:in", "link:NOPE:out", "parent", "count:other", "")) {
            assertThatThrownBy(() -> ExportColumns.resolve(avail, List.of("code", bad)))
                    .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_COLUMN"));
        }
        assertThatThrownBy(() -> ExportColumns.resolve(avail, List.of()))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_COLUMN"));
        assertThat(ExportColumns.resolve(avail, List.of("name", "code", "name")).stream().map(ExportColumns.Column::key)).containsExactly("name", "code");
    }
}
