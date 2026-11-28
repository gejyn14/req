package req.home;

import java.time.Instant;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import req.auth.Role;
import req.flow.Progress;
import req.inbox.Todo;
import req.item.ItemLabel;
import req.meta.ItemType;

/**
 * 내 할 일: what the signed-in user has to do in a project, in the order their role reads it ({@link #LAYOUT}). Every
 * section of the role comes, with its count; one with nothing in it has count 0 and the page folds it to one line.
 * {@code guide}: the first-login guide shows ({@link Guide}).
 */
public record Home(Role role, boolean guide, List<Section> sections) {

    /**
     * FEEDBACK: the new 의견 (a count only). CONFIRM: 확인 대기. TO_ANSWER: 답할 댓글, the open threads the bell told the user
     * of whose last comment is someone else's. REJECTED: the user's 반려된 현업 요구사항. MY_REQS: the
     * user's 현업 요구사항 by status, and every one of them with its 진행, the newest change first. TO_ANALYZE: 제출 현업 요구사항 of the user's 업무. REVISION: BA 요구사항 back with
     * 보완요청 for the user to rewrite. MY_REQUESTS: the user's open 확인요청. RECHECK: 영향확인 대기. MY_ITEMS: what the
     * user owns, by type. UNDOCUMENTED: the user's items with a required field empty, by type. RECENT: 고정 and 최근 본
     * 항목. REQ_TOTALS: the project's 요구사항 by type and status.
     */
    public enum Key {
        FEEDBACK, CONFIRM, TO_ANSWER, REJECTED, MY_REQS, TO_ANALYZE, REVISION, MY_REQUESTS, RECHECK, MY_ITEMS, UNDOCUMENTED, RECENT, REQ_TOTALS
    }

    /**
     * Each role's sections, in the order its home shows them. ADMIN reads the new 의견, then what a BA reads. A 현업 has no
     * 영향확인 to do. A PM reads what a 조회 user reads; their first screen is 현황 (the client's landing).
     */
    static final Map<Role, List<Key>> LAYOUT = new EnumMap<>(Map.of(
            Role.BUSINESS, List.of(Key.CONFIRM, Key.TO_ANSWER, Key.REJECTED, Key.MY_REQS, Key.RECENT),
            Role.BA, List.of(Key.TO_ANALYZE, Key.REVISION, Key.TO_ANSWER, Key.MY_REQUESTS, Key.RECHECK, Key.MY_ITEMS, Key.UNDOCUMENTED, Key.RECENT),
            Role.DEV, List.of(Key.RECHECK, Key.TO_ANSWER, Key.MY_ITEMS, Key.UNDOCUMENTED, Key.RECENT),
            Role.ADMIN, List.of(Key.FEEDBACK, Key.TO_ANALYZE, Key.REVISION, Key.TO_ANSWER, Key.MY_REQUESTS, Key.RECHECK, Key.MY_ITEMS,
                    Key.UNDOCUMENTED, Key.RECENT),
            Role.VIEWER, List.of(Key.RECENT, Key.REQ_TOTALS),
            Role.PM, List.of(Key.RECENT, Key.REQ_TOTALS)));

    /**
     * One section. {@code rows}: its first items ({@link HomeService#ROWS}, or pins and then as many recent ones for
     * RECENT, or the first {@link HomeService#PAGE} for MY_REQS, whose rest GET /home/my-reqs sends); {@code groups}: its counts by type and status; {@code recheck}: 영향확인 대기 by source, as the bell shows it.
     * A section fills the parts it has.
     */
    public record Section(Key key, int count, List<Row> rows, List<Group> groups, List<Todo.Recheck> recheck) {}

    /**
     * One item of a section. {@code by} and {@code at}: who did what put it here, and when (the request, the 반려, the
     * 보완요청, the assignment, the visit, the last comment, a MY_REQS row's last change). {@code note}: the 반려 사유, the
     * 보완요청, who has still to confirm, or the last comment's first line. {@code thread}: the thread a TO_ANSWER row opens,
     * with {@code document} when it is on the item's document. {@code progress}: a MY_REQS row's 진행.
     */
    public record Row(ItemLabel item, String status, Todo.Person by, Instant at, String note, Mark mark, Long thread, boolean document,
            Progress progress) {

        static Row of(ItemLabel item, String status, Todo.Person by, Instant at, String note, Mark mark) {
            return new Row(item, status, by, at, note, mark, null, false, null);
        }
    }

    /** NEW: assigned to the user and not yet read in the bell. PINNED: 고정. */
    public enum Mark { NEW, PINNED }

    /** {@code status} null: counted by type alone. */
    public record Group(ItemType type, String status, int count) {}
}
