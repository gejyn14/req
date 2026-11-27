package req.inbox;

import java.time.Instant;
import java.util.List;
import req.item.ItemLabel;

/**
 * What a user has to do now, read from live state rather than from notifications (which can be read and forgotten).
 * {@code confirm}: 확인 대기, the open rounds that wait for the user's answer, newest request first. {@code recheck}:
 * 영향확인 대기, the user's live flagged items grouped by the source that flagged them, newest flag first.
 */
public record Todo(List<ToConfirm> confirm, List<Recheck> recheck) {

    public record Person(long id, String name) {}

    public record ToConfirm(ItemLabel item, Person requestedBy, Instant requestedAt) {}

    /**
     * The user's items one source flagged: {@code count} of them, the first {@link TodoService#ITEMS_PER_SOURCE} by code
     * in {@code items}; {@code by} and {@code at} are the newest change of the source that flagged one; {@code summary}
     * what the source's changes did, as the bell's 영향확인 note says it (the flag that tells the most), null when none says.
     */
    /**
     * {@code kind}: the source's type and the fields its summary names; {@code same}: the user's open rows of that kind,
     * how many changes and how many of their items ("같은 내용 모두 확인" shows when there is more than one).
     */
    public record Recheck(ItemLabel source, Person by, Instant at, int count, List<ItemLabel> items, String summary, String kind, Same same) {}

    public record Same(int rows, int items) {}
}
