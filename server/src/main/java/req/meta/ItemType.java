package req.meta;

import java.util.List;

/**
 * The sixteen kinds of item. Children (parent != null) live inside their parent item. The order is the order of the
 * lists in the menu and of the 산출물 columns of the 추적표.
 */
public enum ItemType {
    GOAL("RFP 요구사항", "GOAL-", null, Kind.REQUIREMENT, "진행중", "완료"),
    BIZ_REQ("현업 요구사항", "REQ-H-", null, Kind.REQUIREMENT, BizReqStatus.labels()),
    BA_REQ("BA 요구사항", "REQ-B-", null, Kind.REQUIREMENT, BaReqStatus.labels()),
    IT_REQ("IT 요건", "REQ-IT-", null, Kind.REQUIREMENT, ItReqStatus.labels()),
    ENTITY("엔터티", "ENT-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    ENTITY_ATTR("속성", "ATTR-", ENTITY, Kind.CHILD),
    SCREEN("화면", "TMP-SCR-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    SCREEN_IO("화면 IO 항목", "SIO-", SCREEN, Kind.CHILD),
    PROCESS("프로세스명세서", "PRC-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    PROGRAM("프로그램", "TMP-PGM-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    PROGRAM_IO("모듈 IO 항목", "PIO-", PROGRAM, Kind.CHILD),
    INTERFACE("인터페이스", "IF-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    TABLE("테이블", "TMP-TBL-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료"),
    TABLE_COLUMN("컬럼", "COL-", TABLE, Kind.CHILD),
    UNIT_TEST("단위테스트 케이스", "UT-", null, Kind.DELIVERABLE, "작성중", "작성완료"),
    RULE("업무 규칙", "RULE-", null, Kind.DELIVERABLE, "작성중", "검토중", "작성완료");

    public enum Kind { REQUIREMENT, DELIVERABLE, CHILD }

    /** What an item says: its fields, or its co-edited document. */
    public enum Body { FIELDS, DOCUMENT }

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

    /** The status only a BA of the item's 업무 or ADMIN moves an item into or out of (IT 요건's 확정), or null. */
    public String signOff() {
        return this == IT_REQ ? ItReqStatus.CONFIRMED.label() : null;
    }

    /**
     * The status that says a 산출물 is written in full, 작성완료; null for the other kinds. The one place that names it: a
     * move into it needs every 필수 칸, a move out of it a reason (req.flow.Transitions), and 구현 진행 counts the 산출물
     * at it. A template keeps it among the type's statuses.
     */
    public String done() {
        return kind == Kind.DELIVERABLE ? "작성완료" : null;
    }

    /** The statuses are fixed by code, and no template edits them: a workflow's, or those a {@link #signOff()} names. */
    public boolean fixedStatuses() {
        return hasWorkflow() || signOff() != null;
    }

    /**
     * DOCUMENT: the item's content is its co-edited document. It opens on 문서, an empty one is 문서화 미완료, and its
     * template starts with a document.
     */
    public Body body() {
        return switch (this) {
            case PROCESS -> Body.DOCUMENT;
            case GOAL, BIZ_REQ, BA_REQ, IT_REQ, ENTITY, ENTITY_ATTR, SCREEN, SCREEN_IO, PROGRAM, PROGRAM_IO, INTERFACE, TABLE, TABLE_COLUMN,
                    UNIT_TEST, RULE -> Body.FIELDS;
        };
    }

    /**
     * A 산출물 a 단위테스트 tests: a TESTS link starts at one, and a 변경 or 신규 one without a test is a gap. Not a
     * 프로세스명세서: the 프로그램 it describes are tested.
     */
    public boolean tested() {
        return switch (this) {
            case ENTITY, SCREEN, PROGRAM, INTERFACE, TABLE -> true;
            case GOAL, BIZ_REQ, BA_REQ, IT_REQ, ENTITY_ATTR, SCREEN_IO, PROCESS, PROGRAM_IO, TABLE_COLUMN, UNIT_TEST, RULE -> false;
        };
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

    /** The child type that lives inside this one (컬럼 in a 테이블), or null. */
    public ItemType child() {
        for (ItemType t : values()) if (t.parent == this) return t;
        return null;
    }

    /** What a requirement may be written under (its 소속): a 화면 or an 업무 규칙. */
    public boolean owns() {
        return this == SCREEN || this == RULE;
    }

    /** May have a 소속: a 현업 요구사항 (요청) for routing, a BA 요구사항 (명세) numbered under it. */
    public boolean owned() {
        return this == BIZ_REQ || this == BA_REQ;
    }

    public Kind kind() {
        return kind;
    }

    /** Empty for child types, which have no status of their own. */
    public List<String> defaultStatuses() {
        return defaultStatuses;
    }
}
