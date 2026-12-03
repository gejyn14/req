package req.inbox;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import req.auth.UserPrincipal;
import req.change.Summary;
import req.inbox.Todo.Person;
import req.inbox.Todo.Recheck;
import req.inbox.Todo.Same;
import req.inbox.Todo.ToConfirm;
import req.item.ItemLabel;
import req.meta.ItemType;

/**
 * The to-do lists of the bell (and of the 내 할 일 home, later): what the user must confirm and what to re-check, read
 * from the rounds and the flags as they are now. Read only; req.flow and req.impact own those tables.
 */
@Service
public class TodoService {

    static final int ITEMS_PER_SOURCE = 50;

    private final JdbcClient jdbc;

    public TodoService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public Todo todo(UserPrincipal u, long projectId) {
        return new Todo(toConfirm(u.id(), projectId), recheck(u.id(), projectId));
    }

    /** 확인 대기: the open rounds of live BA 요구사항 that wait for the user's answer. */
    List<ToConfirm> toConfirm(long userId, long projectId) {
        return jdbc.sql("""
                select i.id, i.item_type, i.code, i.name, r.requested_by, u.display_name, r.requested_at
                from confirm_recipient c
                  join confirm_round r on r.id = c.round_id
                  join item i on i.id = r.item_id
                  join app_user u on u.id = r.requested_by
                where c.user_id = ? and c.answer is null and r.outcome is null and r.project_id = ? and i.deleted_at is null
                order by r.requested_at desc, r.id desc""")
                .param(userId).param(projectId)
                .query((rs, n) -> new ToConfirm(label(rs, "id"), new Person(rs.getLong("requested_by"), rs.getString("display_name")),
                        instant(rs, "requested_at")))
                .list();
    }

    /** One flag of one of the user's items, with its source. */
    private record Flag(ItemLabel item, ItemLabel source, Person by, Instant at, int said, Long rev, String kind) {}

    /**
     * 영향확인 대기: the user's live items (whose parent, if any, is live) with open flags, grouped by source; the source
     * of the newest flag first, the items by code.
     */
    List<Recheck> recheck(long userId, long projectId) {
        List<Flag> flags = jdbc.sql("""
                select i.id, i.item_type, i.code, i.name, s.id as s_id, s.item_type as s_type, s.code as s_code, s.name as s_name,
                       f.actor_id, a.display_name, f.at, f.summary_rev, coalesce(m.said, 0) as said, m.kind
                from item i
                  join impact_flag f on f.item_id = i.id
                  join item s on s.id = f.source_id
                  join app_user a on a.id = f.actor_id
                  left join impact_summary m on m.rev = f.summary_rev
                  left join item p on p.id = i.parent_id
                where ? = any(i.owner_ids) and i.deleted_at is null and i.project_id = ? and (p.id is null or p.deleted_at is null)
                order by i.code, i.id""")
                .param(userId).param(projectId)
                .query((rs, n) -> new Flag(label(rs, "id"),
                        new ItemLabel(rs.getLong("s_id"), ItemType.valueOf(rs.getString("s_type")), rs.getString("s_code"), rs.getString("s_name")),
                        new Person(rs.getLong("actor_id"), rs.getString("display_name")), instant(rs, "at"), rs.getInt("said"),
                        rs.getObject("summary_rev", Long.class), rs.getString("kind")))
                .list();
        Map<Long, List<Flag>> bySource = new LinkedHashMap<>();
        for (Flag f : flags) bySource.computeIfAbsent(f.source().id(), k -> new ArrayList<>()).add(f);
        Map<Long, Long> mostSaid = new LinkedHashMap<>();
        Map<Long, String> kindOf = new HashMap<>();
        for (List<Flag> group : bySource.values()) {
            Flag most = group.stream().max(Comparator.comparingInt(Flag::said)).orElseThrow();
            if (most.rev() != null) mostSaid.put(most.source().id(), most.rev());
            if (most.kind() != null) kindOf.put(most.source().id(), most.kind());
        }
        Map<String, Set<Long>> sourcesOfKind = new HashMap<>();
        Map<String, Set<Long>> itemsOfKind = new HashMap<>();
        for (Flag f : flags) {
            if (f.kind() == null) continue;
            sourcesOfKind.computeIfAbsent(f.kind(), k -> new HashSet<>()).add(f.source().id());
            itemsOfKind.computeIfAbsent(f.kind(), k -> new HashSet<>()).add(f.item().id());
        }
        Map<Long, String> texts = summaries(mostSaid.values());
        List<Recheck> out = new ArrayList<>();
        for (List<Flag> group : bySource.values()) {
            Flag newest = group.stream().max(Comparator.comparing(Flag::at)).orElseThrow();
            List<ItemLabel> items = group.stream().limit(ITEMS_PER_SOURCE).map(Flag::item).toList();
            String kind = kindOf.get(newest.source().id());
            Same same = kind == null ? null : new Same(sourcesOfKind.get(kind).size(), itemsOfKind.get(kind).size());
            out.add(new Recheck(newest.source(), newest.by(), newest.at(), group.size(), items, texts.get(mostSaid.get(newest.source().id())), kind, same));
        }
        out.sort(Comparator.comparing(Recheck::at).reversed().thenComparing(r -> r.source().code()));
        return out;
    }

    /** The sentences of the stored summaries, by hash; those that say nothing left out. */
    private Map<Long, String> summaries(Collection<Long> revs) {
        Map<Long, String> out = new HashMap<>();
        if (revs.isEmpty()) return out;
        jdbc.sql("select rev, summary::text from impact_summary where rev = any(?)").param(revs.toArray(Long[]::new)).query(rs -> {
            Summary said = Summary.parse(rs.getString(2));
            if (!said.none()) out.put(rs.getLong(1), said.text());
        });
        return out;
    }

    private static ItemLabel label(ResultSet rs, String idColumn) throws SQLException {
        return new ItemLabel(rs.getLong(idColumn), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"));
    }

    private static Instant instant(ResultSet rs, String col) throws SQLException {
        return rs.getObject(col, OffsetDateTime.class).toInstant();
    }
}
