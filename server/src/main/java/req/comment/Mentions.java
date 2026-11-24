package req.comment;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * @-mentions in a comment body. A mention is the token {@code @[표시이름](user:<id>)}; the name inside is only what the
 * writer saw, clients show the user's current name. The ids go to {@code comment.mentions} (Phase 2 notifies them).
 */
@Component
public class Mentions {

    /** The display text may hold anything but brackets and line breaks; ids are at most 18 digits (a long). */
    static final Pattern TOKEN = Pattern.compile("@\\[([^\\[\\]\\r\\n]*)]\\(user:(\\d{1,18})\\)");

    private final JdbcClient jdbc;

    public Mentions(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** Where each token sits in {@code body}: {@code [start, end)} pairs in order (for cutting excerpts and skipping the tokens' text). */
    public static List<int[]> spans(String body) {
        List<int[]> out = new ArrayList<>();
        if (body == null) return out;
        Matcher m = TOKEN.matcher(body);
        while (m.find()) out.add(new int[] {m.start(), m.end()});
        return out;
    }

    /** Every id the body's tokens name, once each, in the order they first appear. */
    public static List<Long> ids(String body) {
        if (body == null) return List.of();
        Set<Long> ids = new LinkedHashSet<>();
        Matcher m = TOKEN.matcher(body);
        while (m.find()) ids.add(Long.parseLong(m.group(2)));
        return List.copyOf(ids);
    }

    /** {@link #ids} without the ids of users that do not exist. */
    public List<Long> extract(String body) {
        List<Long> ids = ids(body);
        if (ids.isEmpty()) return ids;
        Set<Long> existing = new LinkedHashSet<>(jdbc.sql("select id from app_user where id = any(?)")
                .param(ids.toArray(Long[]::new)).query(Long.class).list());
        List<Long> out = new ArrayList<>();
        for (Long id : ids) if (existing.contains(id)) out.add(id);
        return List.copyOf(out);
    }
}
