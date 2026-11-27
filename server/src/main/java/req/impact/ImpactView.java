package req.impact;

import java.time.Instant;
import java.util.List;
import req.link.ItemRef;

/** An item's open 영향확인 flags as the drawer shows them, the newest first, and whether the user may clear them (확인). */
public record ImpactView(List<Reason> reasons, boolean canAck) {

    /**
     * One flag: the item whose change raised it, who made that change when (the newest change of it), and what its changes
     * since the flag was raised did ("C0 길이: 없음 → 20 외 2건"), null when it does not say (a flag from before D1).
     */
    public record Reason(ItemRef source, Person by, Instant at, String summary) {}

    public record Person(long id, String name) {}
}
