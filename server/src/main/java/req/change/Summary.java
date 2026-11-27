package req.change;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.ArrayList;
import java.util.List;
import tools.jackson.databind.json.JsonMapper;

/**
 * What a change did, in the words the 영향확인 and the bell show ("C0 길이: 없음 → 20"): written by whoever makes the
 * change, carried by the {@link Change}, and kept with what it caused (an {@code impact_flag}, a notification). Stored
 * as JSON; the database folds a later summary into a kept one with {@code change_summary} (V38), so a line of the same
 * {@link Line#key} keeps its first {@code from} and takes the later {@code to}.
 */
public record Summary(List<Line> lines, int more) {

    /** Lines a sentence names before "외 N건". */
    public static final int SHOWN = 5;

    /**
     * One thing that changed. {@code key}: what two lines about the same thing share (an item and a field). {@code what}:
     * "C0 길이", "관련 요구사항 추가", "C3 삭제". {@code from}, {@code to}: the values as shown, or null for a line without.
     * {@code blocks}: a document's blocks one save changed (B1's comparison), else null.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Line(String key, String what, String from, String to, Integer blocks) {

        public static Line of(String key, String what) {
            return new Line(key, what, null, null, null);
        }

        String text() {
            if (blocks != null) return what + ": 블록 " + blocks + "개 바뀜";
            if (to == null) return what;
            return what + ": " + (from == null ? "" : from + " → ") + to;
        }
    }

    public Summary {
        lines = List.copyOf(lines);
    }

    public static Summary of(List<Line> lines) {
        return new Summary(lines, 0);
    }

    public static Summary of(Line line) {
        return of(List.of(line));
    }

    /** This one's lines, then the later one's: the database folds lines of one key when it stores them. */
    public Summary then(Summary later) {
        if (later == null) return this;
        List<Line> all = new ArrayList<>(lines);
        all.addAll(later.lines);
        return new Summary(all, more + later.more);
    }

    /** Either, or both one after the other; null when neither. */
    public static Summary join(Summary earlier, Summary later) {
        return earlier == null ? later : earlier.then(later);
    }

    /** The first {@value #SHOWN} lines, then how many more: the one sentence every place shows. Empty for none. */
    public String text() {
        StringBuilder sb = new StringBuilder();
        int shown = Math.min(SHOWN, lines.size());
        for (int i = 0; i < shown; i++) sb.append(i == 0 ? "" : ", ").append(lines.get(i).text());
        int rest = lines.size() - shown + more;
        if (rest > 0) sb.append(sb.isEmpty() ? "" : " ").append("외 ").append(rest).append("건");
        return sb.toString();
    }

    public boolean none() {
        return lines.isEmpty() && more == 0;
    }

    /** As the database keeps it; null for null. */
    public static String json(Summary s) {
        return s == null ? null : JSON.writeValueAsString(s);
    }

    /** From the database's JSON; null for null. */
    public static Summary parse(String json) {
        return json == null ? null : JSON.readValue(json, Summary.class);
    }

    private static final JsonMapper JSON = JsonMapper.shared();
}
