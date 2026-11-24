package req.search;

import java.util.Locale;
import java.util.List;
import req.comment.Mentions;

/** Short plain-text excerpts around a match. */
final class Snippets {

    static final int MAX = 120;
    private static final String ELLIPSIS = "…";

    private Snippets() {}

    /** Where {@code needle} (already lower-cased) starts in {@code text} ignoring case, or -1. */
    static int indexOf(String text, String needle) {
        return text.toLowerCase(Locale.ROOT).indexOf(needle);
    }

    /** Where {@code needle} (lower-cased) first starts in {@code body} outside every mention token, or -1. */
    static int indexOutsideMentions(String body, String needle) {
        String lower = body.toLowerCase(Locale.ROOT);
        List<int[]> tokens = Mentions.spans(body);
        for (int i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + 1)) {
            int from = i;
            int to = i + needle.length();
            if (tokens.stream().noneMatch(t -> from < t[1] && t[0] < to)) return i;
        }
        return -1;
    }

    /** At most {@link #MAX} characters of {@code text} around the match at {@code at}, with an ellipsis where it is cut. */
    static String around(String text, int at, int matchLength) {
        return window(text, at, matchLength, false);
    }

    /** Like {@link #around}, but a cut never lands inside a mention token: the token is kept whole. */
    static String aroundKeepingMentions(String text, int at, int matchLength) {
        return window(text, at, matchLength, true);
    }

    private static String window(String text, int at, int matchLength, boolean keepTokens) {
        if (text.length() <= MAX) return text;
        int start = Math.max(0, at < 0 ? 0 : at - Math.max(0, MAX - matchLength) / 2);
        int end = Math.min(text.length(), start + MAX);
        start = Math.max(0, end - MAX);
        if (keepTokens) {
            for (int[] t : Mentions.spans(text)) {
                if (t[0] < start && start < t[1]) start = t[0];
                if (t[0] < end && end < t[1]) end = t[1];
            }
        }
        return (start > 0 ? ELLIPSIS : "") + text.substring(start, end) + (end < text.length() ? ELLIPSIS : "");
    }
}
