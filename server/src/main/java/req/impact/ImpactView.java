package req.impact;

import java.time.Instant;
import java.util.List;
import req.link.ItemRef;

/** An item's open 영향확인 flags as the drawer shows them, the newest first, and whether the user may clear them (확인). */
public record ImpactView(List<Reason> reasons, boolean canAck) {

    /** One flag: the item whose change raised it, and who made that change when (the newest change of it). */
    public record Reason(ItemRef source, Person by, Instant at) {}

    public record Person(long id, String name) {}
}
