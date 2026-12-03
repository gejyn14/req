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
     * P5's "linked to an item", by item id: its owner and author, and the owners and authors of the live items at the
     * other end of its REFINES links. Only requirements have REFINES links, so a deliverable gets its owner and author.
     * The author is the creator of an item typed in req. An imported item has none, or whoever loaded the 현행 lists
     * would hear of every edit to thousands of items.
     */
    Map<Long, Set<Long>> linked(Collection<Long> itemIds) {
        Map<Long, Set<Long>> out = new HashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("""
                select i.id, x.user_id from item i cross join lateral (select unnest(i.owner_ids) union all values (%s)) x(user_id)
                where i.id = any(?) and x.user_id is not null
                union
                select l.from_id, x.user_id from link l join item o on o.id = l.to_id
                  cross join lateral (select unnest(o.owner_ids) union all values (%s)) x(user_id)
                where l.link_type = 'REFINES' and l.from_id = any(?) and o.deleted_at is null and x.user_id is not null
                union
                select l.to_id, x.user_id from link l join item o on o.id = l.from_id
                  cross join lateral (select unnest(o.owner_ids) union all values (%s)) x(user_id)
                where l.link_type = 'REFINES' and l.to_id = any(?) and o.deleted_at is null and x.user_id is not null"""
                .formatted(author("i"), author("o"), author("o")))
                .param(ids(itemIds)).param(ids(itemIds)).param(ids(itemIds))
                .query(rs -> {
                    out.computeIfAbsent(rs.getLong(1), k -> new TreeSet<>()).add(rs.getLong(2));
                });
        return out;
    }

    /** By item id: its owner and author, and for a child its parent's owner and author. */
    Map<Long, Set<Long>> ownerAndAuthor(Collection<Long> itemIds) {
        Map<Long, Set<Long>> out = new HashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("""
                select i.id, x.user_id from item i left join item p on p.id = i.parent_id
                  cross join lateral (select unnest(i.owner_ids) union all values (%s) union all select unnest(p.owner_ids) union all values (%s)) x(user_id)
                where i.id = any(?) and x.user_id is not null""".formatted(author("i"), author("p")))
                .param(ids(itemIds))
                .query(rs -> {
                    out.computeIfAbsent(rs.getLong(1), k -> new TreeSet<>()).add(rs.getLong(2));
                });
        return out;
    }

    /** By item id: who wrote it, for those not imported. */
    Map<Long, Set<Long>> authors(Collection<Long> itemIds) {
        Map<Long, Set<Long>> out = new HashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("select i.id, x.user_id from item i cross join lateral (values (%s)) x(user_id) where i.id = any(?) and x.user_id is not null"
                        .formatted(author("i")))
                .param(ids(itemIds))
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

    /** The item's creator, or null when its CREATE row came from an import batch (V18's import_batch). */
    /** An item a link names: its parent, if it is a child, and the codes of both. */
    record End(long id, Long parentId, String code, String parentCode) {

        /** The item a change of this one is a change of: itself, or its parent. */
        long root() {
            return parentId == null ? id : parentId;
        }

        String rootCode() {
            return parentId == null ? code : parentCode;
        }
    }

    /** The items by id, those that exist. */
    Map<Long, End> ends(Collection<Long> itemIds) {
        Map<Long, End> out = new HashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("select i.id, i.parent_id, i.code, p.code from item i left join item p on p.id = i.parent_id where i.id = any(?)")
                .param(ids(itemIds))
                .query(rs -> {
                    out.put(rs.getLong(1), new End(rs.getLong(1), rs.getObject(2, Long.class), rs.getString(3), rs.getString(4)));
                });
        return out;
    }

    private static String author(String alias) {
        return """
                case when exists (select 1 from item_history h join import_batch b on b.batch_id = h.batch_id
                  where h.item_id = %1$s.id and h.op = 'CREATE') then null else %1$s.created_by end""".formatted(alias);
    }

    private static Long[] ids(Collection<Long> ids) {
        return ids.toArray(Long[]::new);
    }
}
