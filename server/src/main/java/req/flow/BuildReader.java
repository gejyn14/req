package req.flow;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.ItemType;

/**
 * 구현 진행: of the live 산출물 a BA 요구사항 or IT 요건 links to by REQ_ITEM, how many are at their type's
 * {@link ItemType#done()} status (작성완료). A figure, never a status: nothing moves on it. A child a requirement links
 * to has no status and is not counted. Counted in SQL over the link_from index, one statement for any number of
 * requirements; the 추적표, which holds every link already, counts with {@link #counted} and {@link #done} in memory.
 */
@Repository
public class BuildReader {

    /** {@code done} of {@code total} linked 산출물 are 작성완료. */
    public record Build(int done, int total) {}

    /** One 업무's requirements of one type, summed: done and total over all of them, and how many link to any 산출물. */
    public record BuildCount(Long bizId, ItemType type, int done, int total, int items) {}

    /** The types a requirement's 구현 진행 is shown on. */
    public static final List<ItemType> BUILT = List.of(ItemType.BA_REQ, ItemType.IT_REQ);

    private static final String[] COUNTED = Arrays.stream(ItemType.values()).filter(BuildReader::counted).map(Enum::name).toArray(String[]::new);
    private static final String[] DONE = Arrays.stream(ItemType.values()).filter(BuildReader::counted).map(t -> t.name() + ":" + t.done())
            .toArray(String[]::new);

    private final JdbcClient jdbc;

    BuildReader(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** Whether a requirement's 구현 진행 counts an item of the type: the 산출물, which have a done status. */
    public static boolean counted(ItemType type) {
        return type.done() != null;
    }

    public static boolean done(ItemType type, String status) {
        return counted(type) && Objects.equals(type.done(), status);
    }

    /** Each requirement's 구현 진행; one with no live 산출물 linked has none. */
    public Map<Long, Build> of(Collection<Long> reqIds) {
        Map<Long, Build> out = new HashMap<>();
        if (reqIds.isEmpty()) return out;
        jdbc.sql("""
                select l.from_id, count(*) filter (where d.item_type || ':' || d.status = any(?))::int, count(*)::int
                from link l join item d on d.id = l.to_id
                where l.link_type = 'REQ_ITEM' and l.from_id = any(?) and d.deleted_at is null and d.item_type = any(?)
                group by l.from_id""")
                .param(DONE).param(reqIds.toArray(Long[]::new)).param(COUNTED)
                .query(rs -> {
                    out.put(rs.getLong(1), new Build(rs.getInt(2), rs.getInt(3)));
                });
        return out;
    }

    /**
     * The live BA 요구사항 and IT 요건 by 업무 and type, in these 업무 (empty: every 업무) and this 현행 시스템, their 구현
     * 진행 summed, as the 현황 shows it. A type with no requirement linked to any 산출물 is left out.
     */
    public List<BuildCount> byBiz(long projectId, Collection<Long> bizIds, Long systemId) {
        var q = jdbc.sql("""
                select r.biz_id, r.item_type, count(*) filter (where d.item_type || ':' || d.status = any(?))::int, count(*)::int,
                  count(distinct r.id)::int
                from item r join link l on l.from_id = r.id and l.link_type = 'REQ_ITEM' join item d on d.id = l.to_id
                where r.project_id = ? and r.item_type in ('BA_REQ', 'IT_REQ') and r.deleted_at is null and d.deleted_at is null
                  and d.item_type = any(?) %s %s
                group by 1, 2 order by 1 nulls last, 2""".formatted(bizIds.isEmpty() ? "" : "and r.biz_id = any(?)",
                        systemId == null ? "" : "and r.system_id = ?"))
                .param(DONE).param(projectId).param(COUNTED);
        if (!bizIds.isEmpty()) q = q.param(bizIds.toArray(Long[]::new));
        if (systemId != null) q = q.param(systemId);
        List<BuildCount> out = new ArrayList<>();
        q.query(rs -> {
            out.add(new BuildCount(rs.getObject(1, Long.class), ItemType.valueOf(rs.getString(2)), rs.getInt(3), rs.getInt(4), rs.getInt(5)));
        });
        return out;
    }
}
