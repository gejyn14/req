package req.meta;

import java.util.List;

/** The thirteen kinds of item. Children (parent != null) live inside their parent item. */
public enum ItemType {
    GOAL("원장 목표", "GOAL-", null, Kind.REQUIREMENT, "진행중", "완료"),
    BIZ_REQ("현업 요구사항", "REQ-H-", null, Kind.REQUIREMENT, BizReqStatus.labels()),
    BA_REQ("BA 요구사항", "REQ-B-", null, Kind.REQUIREMENT, BaReqStatus.labels()),
    ENTITY("엔터티", "ENT-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    ENTITY_ATTR("속성", "ATTR-", ENTITY, Kind.CHILD),
    SCREEN("화면", "TMP-SCR-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    SCREEN_IO("화면 IO 항목", "SIO-", SCREEN, Kind.CHILD),
    PROGRAM("프로그램", "TMP-PGM-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    PROGRAM_IO("모듈 IO 항목", "PIO-", PROGRAM, Kind.CHILD),
    INTERFACE("인터페이스", "IF-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    TABLE("테이블", "TMP-TBL-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    TABLE_COLUMN("컬럼", "COL-", TABLE, Kind.CHILD),
    UNIT_TEST("단위테스트 케이스", "UT-", null, Kind.DELIVERABLE, "작성중", "작성완료");

    public enum Kind { REQUIREMENT, DELIVERABLE, CHILD }

    private final String label;
    private final String autoPrefix;
    private final ItemType parent;
    private final Kind kind;
    private final List<String> defaultStatuses;

    ItemType(String label, String autoPrefix, ItemType parent, Kind kind, String... statuses) {
        this(label, autoPrefix, parent, kind, List.of(statuses));
    }

    ItemType(String label, String autoPrefix, ItemType parent, Kind kind, List<String> statuses) {
        this.label = label;
        this.autoPrefix = autoPrefix;
        this.parent = parent;
        this.kind = kind;
        this.defaultStatuses = statuses;
    }

    /** P1: status moves only through 흐름 actions and their automatic rules, never by a cell edit; the labels are fixed. */
    public boolean hasWorkflow() {
        return this == BIZ_REQ || this == BA_REQ;
    }

    public String label() {
        return label;
    }

    public String autoPrefix() {
        return autoPrefix;
    }

    /** The owning item type for a child type, otherwise null. */
    public ItemType parent() {
        return parent;
    }

    public Kind kind() {
        return kind;
    }

    /** Empty for child types, which have no status of their own. */
    public List<String> defaultStatuses() {
        return defaultStatuses;
    }
}
