package req.status;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import req.inbox.Todo.Person;
import req.item.ItemLabel;
import req.status.StatusView.Place;

/**
 * GET /api/projects/{p}/status/weekly: what changed in one week (Monday {@code week} 00:00 to the next Monday 00:00,
 * Asia/Seoul; {@code from} and {@code to}) for the chosen 업무, read from recorded history at {@code at}.
 *
 * <p>{@code counts}: how many of each kind per 업무; an item counts once a kind, a link once (in the 업무 of each end).
 * {@code totals}: the same over every row, a link once. {@code changes}: per kind and 업무 the first time each counted
 * thing happened that week, newest first, at most as many per kind and 업무 as the reader asked for. {@code confirmWaiting} and
 * {@code impactWaiting}: the 확인요청 and the 영향확인 open longest now; {@code confirmWaitingCount} and
 * {@code impactWaitingCount}: how many are open in all. {@code unrecorded}: the kinds whose record began
 * after the week started, so its count may miss what came before. {@code kinds}: each kind's label, in column order.
 *
 * <p>Items count in the 업무 they are in now. Deleted items still count, marked {@code deleted}.
 */
public record WeeklyReport(LocalDate week, Instant from, Instant to, Instant at, Map<Kind, String> kinds, List<Place> biz, List<KindCount> counts,
        Map<Kind, Integer> totals, List<Change> changes, List<Waiting> confirmWaiting, List<Waiting> impactWaiting, int confirmWaitingCount,
        int impactWaitingCount, List<Unrecorded> unrecorded) {

    public record KindCount(Kind kind, Long bizId, int count) {}

    /** {@code detail}: the other end of a link, the 영향확인's sources. */
    public record Change(Kind kind, ItemLabel item, Long bizId, boolean deleted, Instant at, Person by, String detail) {}

    /** {@code since}: the request, or the oldest open flag's raise. {@code note}: who still has to confirm, the sources. */
    public record Waiting(ItemLabel item, Long bizId, Instant since, Person by, String note) {}

    public record Unrecorded(Kind kind, Instant since) {}

    /** The first {@code limit} of a waiting list, and how many it has. */
    public record Waits(List<Waiting> rows, int total) {}
}
