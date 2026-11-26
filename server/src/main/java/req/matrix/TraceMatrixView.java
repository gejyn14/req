package req.matrix;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import req.meta.ItemType;

/**
 * GET /api/projects/{p}/trace-matrix: the whole project's 요구사항추적표 and its gaps, built at {@code at}. Rows and gap
 * lists name items by id; {@code items} holds each item named, and the parent of each child named.
 */
public record TraceMatrixView(Instant at, List<Column> columns, Map<Long, Item> items, List<Row> rows, List<GapList> gaps) {

    /** One 산출물 column: the cells of {@link Row#cells()} under this type. */
    public record Column(ItemType type, String label) {}

    /** origin is the 구분 label as {@link req.link.OriginLabel} gives it ("" for requirements); status is "" for a child. */
    public record Item(long id, ItemType type, String code, String name, String status, String origin, Long bizId, Long systemId,
            Long parentId) {}

    /**
     * One (현업, BA) pair; either side is null when the other has no partner. goal: the 현업's 원장 목표. cells: the BA's
     * REQ_ITEM targets and the 프로그램 its 프로세스명세서 describe, by column type, a child under its parent's type. tests:
     * the 단위테스트, which are the BA's UNIT_TEST targets and the TESTS of the other items of the row (a child's through its
     * parent).
     */
    public record Row(Long goal, Long biz, Long ba, Map<ItemType, List<Long>> cells, List<Long> tests) {}

    public record GapList(Gap gap, String label, List<Long> ids) {}
}
