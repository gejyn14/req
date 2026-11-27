package req.matrix;

import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.ItemType;

/** SQL for not_applicable, and the item reads the 누락 점검's bulk actions check before they write. */
@Repository
class NotApplicableRepository {

    /** A locked item; {@code bizId} falls back to the parent's for a child, and {@code live} needs the parent live too. */
    record Target(long id, ItemType type, long projectId, Long parentId, Long bizId, boolean live) {}

    private final JdbcClient jdbc;

    NotApplicableRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    private static Long[] longs(Collection<Long> c) {
        return c.toArray(Long[]::new);
    }

    /** The items (missing ids absent), locked in ascending id order as link changes lock their ends. */
    List<Target> lock(Collection<Long> ids) {
        return jdbc.sql("""
                select i.id, i.item_type, i.project_id, i.parent_id, coalesce(i.biz_id, p.biz_id) as biz_id,
                  i.deleted_at is null and (p.id is null or p.deleted_at is null) as live
                from item i left join item p on p.id = i.parent_id where i.id = any(?) order by i.id for update of i""")
                .param(longs(ids)).query((rs, n) -> new Target(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getLong("project_id"),
                        rs.getObject("parent_id", Long.class), rs.getObject("biz_id", Long.class), rs.getBoolean("live")))
                .list();
    }

    /** The reasons of those of the items that have one. */
    Map<Long, String> reasons(Collection<Long> ids) {
        Map<Long, String> out = new HashMap<>();
        jdbc.sql("select item_id, reason from not_applicable where item_id = any(?)").param(longs(ids)).query(rs -> {
            out.put(rs.getLong(1), rs.getString(2));
        });
        return out;
    }

    /** Each item gets the reason, set by the user now: a new row, or the row it had with the reason replaced. */
    void put(long projectId, Collection<Long> ids, String reason, long userId, Instant at) {
        jdbc.sql("""
                insert into not_applicable (item_id, project_id, reason, set_by, set_at)
                select t.id, ?, ?, ?, ? from unnest(?::bigint[]) t(id)
                on conflict (item_id) do update set reason = excluded.reason, set_by = excluded.set_by, set_at = excluded.set_at""")
                .param(projectId).param(reason).param(userId).param(at.atOffset(ZoneOffset.UTC)).param(longs(ids)).update();
    }

    /** Deletes the rows of the items; the reasons of those that had one. */
    Map<Long, String> delete(Collection<Long> ids) {
        Map<Long, String> out = new HashMap<>();
        jdbc.sql("delete from not_applicable where item_id = any(?) returning item_id, reason").param(longs(ids)).query(rs -> {
            out.put(rs.getLong(1), rs.getString(2));
        });
        return out;
    }
}
