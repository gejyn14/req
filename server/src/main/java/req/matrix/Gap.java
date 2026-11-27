package req.matrix;

import req.meta.ItemType;

/** The kinds of gap the 요구사항추적표's 누락 점검 lists, each with its label and what it counts, in words a reader can repeat. */
public enum Gap {
    BIZ_WITHOUT_BA("BA 요구사항 없는 현업 요구사항", "BA 요구사항으로 이어지지 않은 현업 요구사항입니다."),
    BA_WITHOUT_DELIVERABLE("산출물 없는 BA 요구사항", "산출물로 이어지지 않은 BA 요구사항입니다."),
    IT_WITHOUT_DELIVERABLE("산출물 없는 IT 요건", "산출물로 이어지지 않은 IT 요건입니다. 해당 없음으로 정한 IT 요건은 빠집니다."),
    NEW_WITHOUT_REQ("요구사항 없는 신규 항목",
            "어느 요구사항에도 이어지지 않은 신규 산출물입니다. 하위 항목은 상위 항목이 이어져 있으면 빠집니다. 해당 없음으로 정한 항목도 빠집니다. 상위 항목의 해당 없음은 하위 항목을 빼지 않습니다."),
    UNTESTED("단위테스트 없는 변경·신규 항목",
            "구분이 변경이나 신규인데 단위테스트 케이스가 없는 엔터티, 화면, 프로그램, 인터페이스, 테이블입니다. 하위 항목이 변경이나 신규여도 셉니다."),
    UNDOCUMENTED("필수 칸 빈 항목", "필수 칸이 비었거나, 문서가 내용인 항목의 문서가 빈 항목입니다. 종류마다 어느 칸인지는 문서화 표 아래에 있습니다."),
    IMPACT("영향확인 필요", "이어진 항목이 바뀌어 다시 확인해야 하는 항목입니다.");

    private final String label;
    private final String rule;

    /**
     * The list a 해당 없음 takes an item of the type off: a 산출물 or child needs no requirement, an IT 요건 no 산출물 (a
     * ruling of I1 the user may change). Null for the other requirements, which are never set aside.
     */
    public static Gap setAsideFrom(ItemType type) {
        if (type == ItemType.IT_REQ) return IT_WITHOUT_DELIVERABLE;
        return type.kind() == ItemType.Kind.REQUIREMENT ? null : NEW_WITHOUT_REQ;
    }

    /** Whether an item may be set aside from this list as 해당 없음. */
    public boolean setsAside() {
        for (ItemType t : ItemType.values()) if (setAsideFrom(t) == this) return true;
        return false;
    }

    Gap(String label, String rule) {
        this.label = label;
        this.rule = rule;
    }

    public String label() {
        return label;
    }

    public String rule() {
        return rule;
    }
}
