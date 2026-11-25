package req.item;

import java.util.Collection;
import java.util.HashSet;
import java.util.Set;

/**
 * What one batch knows of a code scope's live codes (a top-level type, or one parent's children): all of them, read at
 * once, or only the codes it asked about. The batch holds the list's lock, so what it learned stays true; its own creates
 * add their codes.
 */
final class LiveCodes {

    private final Set<String> taken;
    /** The codes asked about, found or not; null when {@link #taken} holds every live code. */
    private final Set<String> asked;
    /** How many automatic codes the next widening asks about. */
    private int ahead;

    private LiveCodes(Set<String> taken, Set<String> asked, int ahead) {
        this.taken = taken;
        this.asked = asked;
        this.ahead = ahead;
    }

    /** Every live code of the scope. */
    static LiveCodes all(Set<String> codes) {
        return new LiveCodes(codes, null, 0);
    }

    /** Nothing known yet; the first widening asks about {@code ahead} automatic codes. */
    static LiveCodes probed(int ahead) {
        return new LiveCodes(new HashSet<>(), new HashSet<>(), ahead);
    }

    /** Whether the code's state is known without asking the database. */
    boolean knows(String code) {
        return asked == null || asked.contains(code) || taken.contains(code);
    }

    boolean taken(String code) {
        return taken.contains(code);
    }

    void add(String code) {
        taken.add(code);
    }

    /** The answer to asking about {@code codes}: {@code found} are live. */
    void answered(Collection<String> codes, Collection<String> found) {
        asked.addAll(codes);
        taken.addAll(found);
    }

    /** How many automatic codes to ask about now; twice as many the next time. */
    int widen() {
        int n = ahead;
        ahead *= 2;
        return n;
    }
}
