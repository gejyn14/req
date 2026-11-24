package req.search;

import java.util.Locale;
import java.util.regex.Matcher;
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
            Matcher m = Mentions.TOKEN.matcher(text);
            while (m.find()) {
                if (m.start() < start && start < m.end()) start = m.start();
                if (m.start() < end && end < m.end()) end = m.end();
            }
        }
        return (start > 0 ? ELLIPSIS : "") + text.substring(start, end) + (end < text.length() ? ELLIPSIS : "");
    }
}
