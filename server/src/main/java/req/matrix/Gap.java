package req.matrix;

/** The kinds of gap the 요구사항추적표's 누락 점검 lists, each with its label. */
public enum Gap {
    BIZ_WITHOUT_BA("BA 요구사항 없는 현업 요구사항"),
    BA_WITHOUT_DELIVERABLE("산출물 없는 BA 요구사항"),
    NEW_WITHOUT_REQ("요구사항 없는 신규 항목"),
    UNTESTED("단위테스트 없는 변경·신규 항목"),
    UNDOCUMENTED("문서화 미완료"),
    IMPACT("영향확인 필요");

    private final String label;

    Gap(String label) {
        this.label = label;
    }

    public String label() {
        return label;
    }
}
