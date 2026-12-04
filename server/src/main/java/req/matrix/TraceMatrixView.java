package req.matrix;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import req.flow.BuildReader.Build;
import req.meta.ItemType;

/**
 * GET /api/projects/{p}/trace-matrix: the whole project's 요구사항추적표 and its gaps, built at {@code at}. Rows and gap
 * lists name items by id; {@code items} holds each item named, and the parent of each child named. {@code notApplicable}:
 * the items 요구사항 없는 신규 항목 or 산출물 없는 IT 요건 would list but for their 해당 없음, in their order. {@code builds}:
 * each row's BA 요구사항 or IT 요건 with a live 산출물 linked, its 구현 진행 (req.flow.BuildReader).
 */
public record TraceMatrixView(Instant at, List<Column> columns, Map<Long, Item> items, List<Row> rows, List<GapList> gaps,
        List<NotApplicable> notApplicable, Map<Long, Build> builds) {

    /** One 산출물 column: the cells of {@link Row#cells()} under this type. */
    public record Column(ItemType type, String label) {}

    /** origin is the 구분 label as {@link req.link.OriginLabel} gives it ("" for requirements); status is "" for a child. */
    public record Item(long id, ItemType type, String code, String name, String status, String origin, Long bizId, Long systemId,
            Long parentId) {}

    /**
     * One (현업, BA) pair, either side null when the other has no partner; or an IT 요건 in {@code req} with {@code biz}
     * null. req: the BA 요구사항 or IT 요건. goal: the 현업's or the IT 요건's RFP 요구사항. cells: req's REQ_ITEM targets and the
     * 프로그램 its 프로세스명세서 describe, by column type, a child under its parent's type. tests: the 단위테스트, which are
     * req's UNIT_TEST targets and the TESTS of the other items of the row (a child's through its parent).
     */
    public record Row(Long goal, Long biz, Long req, Map<ItemType, List<Long>> cells, List<Long> tests) {}

    public record GapList(Gap gap, String label, List<Long> ids) {}

    /**
     * 해당 없음: the item is off the {@code gap} list it would be on (a 산출물 needs no requirement, an IT 요건 no 산출물), as
     * {@code by} (a display name) said at {@code at}, for {@code reason}.
     */
    public record NotApplicable(long id, Gap gap, String reason, String by, Instant at) {}
}
