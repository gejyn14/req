package req.inbox;

import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** Resolves {@link Ask.Audience}s to users: one statement per audience kind per pass. */
@Repository
class Recipients {

    private final JdbcClient jdbc;

    Recipients(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * P5's "linked to an item", by item id: its owner and creator, and the owners and creators of the live items at the
     * other end of its REFINES links. Only requirements have REFINES links, so a deliverable gets its owner and creator.
     */
    Map<Long, Set<Long>> linked(Collection<Long> itemIds) {
        Map<Long, Set<Long>> out = new HashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("""
                select i.id, i.owner_id as user_id from item i where i.id = any(?) and i.owner_id is not null
                union
                select i.id, i.created_by from item i where i.id = any(?)
                union
                select l.from_id, x.user_id from link l join item o on o.id = l.to_id
                  cross join lateral (values (o.owner_id), (o.created_by)) x(user_id)
                where l.link_type = 'REFINES' and l.from_id = any(?) and o.deleted_at is null and x.user_id is not null
                union
                select l.to_id, x.user_id from link l join item o on o.id = l.from_id
                  cross join lateral (values (o.owner_id), (o.created_by)) x(user_id)
                where l.link_type = 'REFINES' and l.to_id = any(?) and o.deleted_at is null and x.user_id is not null""")
                .param(ids(itemIds)).param(ids(itemIds)).param(ids(itemIds)).param(ids(itemIds))
                .query(rs -> {
                    out.computeIfAbsent(rs.getLong(1), k -> new TreeSet<>()).add(rs.getLong(2));
                });
        return out;
    }

    /** By thread id: who started it and who wrote a comment in it that is not deleted. */
    Map<Long, Set<Long>> threadPeople(Collection<Long> threadIds) {
        Map<Long, Set<Long>> out = new HashMap<>();
        if (threadIds.isEmpty()) return out;
        jdbc.sql("""
                select t.id, t.created_by from comment_thread t where t.id = any(?)
                union
                select c.thread_id, c.author_id from comment c where c.thread_id = any(?) and c.deleted_at is null""")
                .param(ids(threadIds)).param(ids(threadIds))
                .query(rs -> {
                    out.computeIfAbsent(rs.getLong(1), k -> new TreeSet<>()).add(rs.getLong(2));
                });
        return out;
    }

    private static Long[] ids(Collection<Long> ids) {
        return ids.toArray(Long[]::new);
    }
}
