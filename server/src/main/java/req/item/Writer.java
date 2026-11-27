package req.item;

import java.util.List;
import java.util.Map;
import req.auth.UserPrincipal;
import req.change.Cause;
import req.change.Origin;

/** Who a batch writes as. Only {@link ItemService} builds one. */
sealed interface Writer {

    long actorId();

    Origin origin();

    /**
     * A person's cells, each checked against Permissions. IMPORT: an Excel import. {@code continues}: an edit may go on
     * with the person's edit of the same field minutes ago ({@link BatchRun#EDIT_WINDOW}) instead of starting a history row.
     */
    record Person(UserPrincipal user, Origin origin, boolean continues) implements Writer {
        @Override
        public long actorId() {
            return user.id();
        }
    }

    /**
     * A transition req.flow decided under its own locks: status cells of the types with a workflow and nothing else, no
     * permission check, as the cause's actor. {@code causes}: each written item's history cause; {@code events}: the
     * EVENT rows that go with them.
     */
    record Flow(Cause cause, Map<Long, String> causes, List<HistoryEvent> events) implements Writer {
        @Override
        public long actorId() {
            return cause.actorId();
        }

        @Override
        public Origin origin() {
            return cause.origin();
        }
    }
}
