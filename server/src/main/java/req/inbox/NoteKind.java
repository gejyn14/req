package req.inbox;

/**
 * What a notification tells (P5, P5a), declared in precedence order: within one NOTIFY pass the earliest kind wins per
 * (user, item), so a recipient asked to confirm gets no STATUS for the same change. {@link #repeat} says what a repeat
 * does while the row is unread, {@link #per} what one unread row stands for, {@link #opens(int)} what a click in the
 * bell opens.
 */
public enum NoteKind {
    MENTION(Repeat.NEW_ROW, Opens.COMMENTS),
    REPLY(Repeat.NEW_ROW, Opens.COMMENTS),
    /** A new thread on an item the user wrote or owns. */
    COMMENT(Repeat.NEW_ROW, Opens.COMMENTS),
    CONFIRM_REQUEST(Repeat.NEW_ROW, Opens.ITEM),
    CONFIRM_RESULT(Repeat.NEW_ROW, Opens.ITEM),
    /** @ in an item's text, not a comment's: opens the item, since no thread holds it. */
    TEXT_MENTION(Repeat.NEW_ROW, Opens.ITEM),
    /** One unread row per assigner: pasting 300 owners is one note that counts 300 and names the newest item. */
    ASSIGNED(Repeat.ADD_COUNT, Per.ACTOR, Opens.ITEM, Opens.MY_ITEMS),
    IMPACT(Repeat.REPLACE_COUNT, Opens.RECHECK),
    STATUS(Repeat.ADD_COUNT, Opens.ITEM),
    CHANGE(Repeat.ADD_COUNT, Opens.HISTORY),
    /**
     * A link added, removed or changed on an item the user is told of ({@link Ask#linked}): one unread row per person who
     * linked, its lines naming each item, so a link setup made one link at a time is one note per person, not one per item.
     */
    LINKED(Repeat.ADD_COUNT, Per.ACTOR, Opens.LINKS, Opens.LINKS),
    /**
     * A 확인요청 left unanswered (Reminders): one unread row per item, its count the days it has waited; the next reminder
     * replaces it. The nightly job writes it, not a change, so a NOTIFY pass's precedence never meets it.
     */
    CONFIRM_REMINDER(Repeat.REPLACE_COUNT, Opens.ITEM),
    /** An 영향확인 left unconfirmed on the user's item (Reminders): as {@link #CONFIRM_REMINDER}. */
    IMPACT_REMINDER(Repeat.REPLACE_COUNT, Opens.ITEM);

    /**
     * NEW_ROW: every note is its own row. ADD_COUNT: one unread row counts the repeats. REPLACE_COUNT: one unread row
     * whose count is a state the newest note carries (IMPACT: the user's open flags from the source now).
     */
    public enum Repeat { NEW_ROW, ADD_COUNT, REPLACE_COUNT }

    /**
     * With the user and the kind, what one unread row of a coalescing kind is one of: ITEM, the item; ACTOR, the person
     * who acted, on any number of items (the row names the newest).
     */
    public enum Per { ITEM, ACTOR }

    /**
     * ITEM: the item's page; COMMENTS: its 댓글 tab; HISTORY: its 변경 이력 tab; RECHECK: the bell's 영향확인 대기 list; MY_ITEMS:
     * the home's 내 담당 항목; LINKS: the note's own page, its links by item ({@link LinkedNote}).
     */
    public enum Opens {
        ITEM("item"), COMMENTS("comments"), HISTORY("history"), RECHECK("recheck"), MY_ITEMS("my-items"), LINKS("links");

        public final String wire;

        Opens(String wire) {
            this.wire = wire;
        }
    }

    private final Repeat repeat;
    private final Per per;
    private final Opens one;
    private final Opens many;

    NoteKind(Repeat repeat, Opens opens) {
        this(repeat, Per.ITEM, opens, opens);
    }

    NoteKind(Repeat repeat, Per per, Opens one, Opens many) {
        this.repeat = repeat;
        this.per = per;
        this.one = one;
        this.many = many;
    }

    public Repeat repeat() {
        return repeat;
    }

    public Per per() {
        return per;
    }

    /** A row per actor that counts several items opens where they are all listed. */
    public Opens opens(int count) {
        return count > 1 ? many : one;
    }

    public boolean coalesces() {
        return repeat != Repeat.NEW_ROW;
    }

    public boolean outranks(NoteKind other) {
        return ordinal() < other.ordinal();
    }

    /** A note about a thread (MENTION, REPLY, COMMENT), not about the item's own change: it outranks only its own kinds. */
    public boolean inThread() {
        return opens(1) == Opens.COMMENTS;
    }
}
