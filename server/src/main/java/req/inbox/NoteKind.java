package req.inbox;

/**
 * What a notification tells (P5, P5a), declared in precedence order: within one NOTIFY pass the earliest kind wins per
 * (user, item), so a recipient asked to confirm gets no STATUS for the same change. {@link #repeat} says what a repeat
 * does while the row is unread; {@link #opens} what a click in the bell opens.
 */
public enum NoteKind {
    MENTION(Repeat.NEW_ROW, Opens.COMMENTS),
    REPLY(Repeat.NEW_ROW, Opens.COMMENTS),
    CONFIRM_REQUEST(Repeat.NEW_ROW, Opens.ITEM),
    CONFIRM_RESULT(Repeat.NEW_ROW, Opens.ITEM),
    ASSIGNED(Repeat.NEW_ROW, Opens.ITEM),
    IMPACT(Repeat.REPLACE_COUNT, Opens.RECHECK),
    STATUS(Repeat.ADD_COUNT, Opens.ITEM),
    CHANGE(Repeat.ADD_COUNT, Opens.ITEM);

    /**
     * NEW_ROW: every note is its own row. ADD_COUNT: one unread row per (user, item, kind) counts the repeats.
     * REPLACE_COUNT: one unread row per (user, item, kind) whose count is a state the newest note carries (IMPACT: the
     * user's open flags from the source now).
     */
    public enum Repeat { NEW_ROW, ADD_COUNT, REPLACE_COUNT }

    /** ITEM: the item's page; COMMENTS: its 댓글 tab; RECHECK: the bell's 영향확인 대기 list. */
    public enum Opens {
        ITEM("item"), COMMENTS("comments"), RECHECK("recheck");

        public final String wire;

        Opens(String wire) {
            this.wire = wire;
        }
    }

    private final Repeat repeat;
    private final Opens opens;

    NoteKind(Repeat repeat, Opens opens) {
        this.repeat = repeat;
        this.opens = opens;
    }

    public Repeat repeat() {
        return repeat;
    }

    public Opens opens() {
        return opens;
    }

    public boolean coalesces() {
        return repeat != Repeat.NEW_ROW;
    }

    public boolean outranks(NoteKind other) {
        return ordinal() < other.ordinal();
    }
}
