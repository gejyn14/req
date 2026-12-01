package req.screen;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** A line diff of one file between two versions of a screen's HTML, in hunks with three lines of context around each change. */
public final class ScreenDiff {

    static final int CONTEXT = 3;
    /** The most cells the changed middle is compared in; above it the middle shows as removed and added whole. */
    static final long MAX_CELLS = 2_000_000;

    /** {@code k}: ' ' in both, '-' only in the older, '+' only in the newer; {@code a}, {@code b}: its line number in each, 0 for none. */
    public record Line(char k, int a, int b, String t) {}

    public record Hunk(int fromStart, int fromCount, int toStart, int toCount, List<Line> lines) {}

    /** {@code fromMissing}/{@code toMissing}: the file is not in that version, so every line of the other is added or removed. */
    public record Result(int from, int to, String path, boolean fromMissing, boolean toMissing, int added, int removed, List<Hunk> hunks) {

        /** As {@code diff -u} writes it. */
        public String unified() {
            StringBuilder out = new StringBuilder();
            out.append("--- 판 ").append(from).append(' ').append(fromMissing ? "(없음)" : path).append('\n');
            out.append("+++ 판 ").append(to).append(' ').append(toMissing ? "(없음)" : path).append('\n');
            for (Hunk h : hunks) {
                out.append("@@ -").append(h.fromStart()).append(',').append(h.fromCount())
                        .append(" +").append(h.toStart()).append(',').append(h.toCount()).append(" @@\n");
                for (Line l : h.lines()) out.append(l.k()).append(l.t()).append('\n');
            }
            return out.toString();
        }
    }

    private ScreenDiff() {}

    /** {@code a} and {@code b}: the file's text in each version, null where the version has no such file. */
    static Result of(int from, int to, String path, String a, String b) {
        List<String> x = lines(a), y = lines(b);
        List<Line> all = lines(x, y);
        int added = 0, removed = 0;
        for (Line l : all) {
            if (l.k() == '+') added++;
            else if (l.k() == '-') removed++;
        }
        return new Result(from, to, path, a == null, b == null, added, removed, hunks(all));
    }

    static List<String> lines(String s) {
        if (s == null || s.isEmpty()) return List.of();
        List<String> out = new ArrayList<>(Arrays.asList(s.split("\r?\n", -1)));
        if (out.getLast().isEmpty()) out.removeLast();
        return out;
    }

    /** Every line of both, in order: the common start and end kept, the middle by longest common subsequence. */
    static List<Line> lines(List<String> x, List<String> y) {
        int n = x.size(), m = y.size();
        int pre = 0;
        while (pre < n && pre < m && x.get(pre).equals(y.get(pre))) pre++;
        int suf = 0;
        while (suf < n - pre && suf < m - pre && x.get(n - 1 - suf).equals(y.get(m - 1 - suf))) suf++;
        List<Line> out = new ArrayList<>();
        for (int i = 0; i < pre; i++) out.add(new Line(' ', i + 1, i + 1, x.get(i)));
        int xn = n - pre - suf, yn = m - pre - suf;
        if ((long) xn * yn > MAX_CELLS) {
            for (int i = 0; i < xn; i++) out.add(new Line('-', pre + i + 1, 0, x.get(pre + i)));
            for (int j = 0; j < yn; j++) out.add(new Line('+', 0, pre + j + 1, y.get(pre + j)));
        } else {
            // lcs[i][j]: the longest common subsequence of the middles from i and j on
            int[][] lcs = new int[xn + 1][yn + 1];
            for (int i = xn - 1; i >= 0; i--) {
                for (int j = yn - 1; j >= 0; j--) {
                    lcs[i][j] = x.get(pre + i).equals(y.get(pre + j)) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
                }
            }
            int i = 0, j = 0;
            while (i < xn || j < yn) {
                if (i < xn && j < yn && x.get(pre + i).equals(y.get(pre + j))) {
                    out.add(new Line(' ', pre + i + 1, pre + j + 1, x.get(pre + i)));
                    i++;
                    j++;
                } else if (i < xn && (j == yn || lcs[i + 1][j] >= lcs[i][j + 1])) {
                    out.add(new Line('-', pre + i + 1, 0, x.get(pre + i)));
                    i++;
                } else {
                    out.add(new Line('+', 0, pre + j + 1, y.get(pre + j)));
                    j++;
                }
            }
        }
        for (int k = suf; k > 0; k--) out.add(new Line(' ', n - k + 1, m - k + 1, x.get(n - k)));
        return out;
    }

    /** The changes with up to {@link #CONTEXT} unchanged lines around each; changes closer than twice that share a hunk. */
    static List<Hunk> hunks(List<Line> all) {
        List<Hunk> out = new ArrayList<>();
        int i = 0;
        while (i < all.size()) {
            while (i < all.size() && all.get(i).k() == ' ') i++;
            if (i == all.size()) break;
            int start = Math.max(0, i - CONTEXT);
            int end = i; // one past the last change so far
            int j = i;
            while (j < all.size()) {
                if (all.get(j).k() != ' ') {
                    end = j + 1;
                    j++;
                } else if (j - end < 2 * CONTEXT) {
                    j++;
                } else {
                    break;
                }
            }
            int stop = Math.min(all.size(), end + CONTEXT);
            List<Line> lines = List.copyOf(all.subList(start, stop));
            out.add(new Hunk(first(lines, true), (int) lines.stream().filter(l -> l.k() != '+').count(),
                    first(lines, false), (int) lines.stream().filter(l -> l.k() != '-').count(), lines));
            i = stop;
        }
        return out;
    }

    /** The hunk's first line number in the older ({@code older}) or the newer version, as diff -u counts an empty side. */
    private static int first(List<Line> lines, boolean older) {
        for (Line l : lines) {
            int n = older ? l.a() : l.b();
            if (n > 0) return n;
        }
        return 0;
    }
}
