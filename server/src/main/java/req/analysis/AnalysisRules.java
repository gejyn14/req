package req.analysis;

import java.math.BigDecimal;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import req.template.RichText;

/**
 * What a run does with one field of an item it met before or meets now (brief A1 §4). The analysis's value {@code next}:
 * <ul>
 * <li>the same as the analysis said last time ({@code seen}): nothing, so a file run twice changes nothing and a dismissed
 * proposal stays dismissed;</li>
 * <li>the item not reviewed and the field still as the import wrote it ({@code wrote}), or empty and never written by
 * it: written in place;</li>
 * <li>otherwise (a person's value, or a reviewed item): a proposal, unless the item holds that value already.</li>
 * </ul>
 * An empty {@code next} is no news: the analysis did not say.
 */
final class AnalysisRules {

    enum Act { NOTHING, WRITE, PROPOSE, SETTLED }

    private AnalysisRules() {}

    /**
     * {@code hasSeen}/{@code hasWrote}: whether the import's row holds the address at all. SETTLED: the item holds the new
     * value already (a person wrote it), so the analysis is seen and no proposal is left.
     */
    static Act decide(boolean reviewed, boolean hasSeen, Object seen, boolean hasWrote, Object wrote, Object current, Object next) {
        if (empty(next)) return Act.NOTHING;
        if (hasSeen && same(seen, next)) return Act.NOTHING;
        boolean aiOwned = hasWrote ? same(current, wrote) : empty(current);
        if (!reviewed && aiOwned) return Act.WRITE;
        return same(current, next) ? Act.SETTLED : Act.PROPOSE;
    }

    static boolean empty(Object v) {
        return v == null || v instanceof String s && s.isBlank() || v instanceof Collection<?> c && c.isEmpty() || v instanceof Map<?, ?> m && m.isEmpty();
    }

    /**
     * Equal values as a cell holds them: numbers by value, lists by their items as text in any order for link codes
     * (callers sort them), a rich text body by its text.
     */
    static boolean same(Object a, Object b) {
        if (empty(a) || empty(b)) return empty(a) && empty(b);
        if (a instanceof Map<?, ?> || b instanceof Map<?, ?>) return Objects.equals(RichText.textOf(a), RichText.textOf(b));
        if (a instanceof Number x && b instanceof Number y) return new BigDecimal(x.toString()).compareTo(new BigDecimal(y.toString())) == 0;
        if (a instanceof Collection<?> x && b instanceof Collection<?> y) {
            return x.stream().map(String::valueOf).toList().equals(y.stream().map(String::valueOf).toList());
        }
        return String.valueOf(a).equals(String.valueOf(b));
    }

    /** A link cell's codes, sorted: the value a run compares and keeps. */
    static List<String> sorted(Collection<String> codes) {
        return codes.stream().sorted().distinct().toList();
    }
}
