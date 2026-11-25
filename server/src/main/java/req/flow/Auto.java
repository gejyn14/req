package req.flow;

/** The automatic rules, as the history cause {@code AUTO:<name>} of the status rows they write (O4). */
enum Auto {
    /** P2: a REFINES link to a BA 요구사항 was added while the 현업 요구사항 was 제출. */
    REFINES_ADDED,
    /** P3: every recipient of the round answered 확인. */
    ALL_CONFIRMED,
    /** P3: a recipient answered 보완요청. */
    CHANGES_REQUESTED,
    /** P3, P3a: the BA 요구사항's content changed while it was 확인완료 or 확인요청. */
    CONTENT_CHANGED,
    /** P2: the 현업 요구사항 follows its BA 요구사항 between 분석중 and 반영완료. */
    ROLLUP;

    String cause() {
        return "AUTO:" + name();
    }
}
