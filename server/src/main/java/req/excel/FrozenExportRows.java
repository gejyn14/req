package req.excel;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.springframework.jdbc.core.simple.JdbcClient;
import req.baseline.BaselineLabels.FrozenNames;
import req.item.ItemRepository;
import req.meta.ItemType;
import req.meta.LinkType;
import tools.jackson.databind.ObjectReader;

/**
 * The reads of one export chunk from a baseline's copy: its items and links, with the 업무, 현행 시스템 and user names
 * frozen when it was taken. A baseline holds no comments or files, so their count columns are never asked of it.
 */
final class FrozenExportRows implements ExportRows {

    private final JdbcClient jdbc;
    private final ObjectReader mapReader;
    private final long baselineId;
    private final FrozenNames names;

    FrozenExportRows(JdbcClient jdbc, ObjectReader mapReader, long baselineId, FrozenNames names) {
        this.jdbc = jdbc;
        this.mapReader = mapReader;
        this.baselineId = baselineId;
        this.names = names;
    }

    private static Long[] longs(Collection<Long> c) {
        return c.toArray(Long[]::new);
    }

    private static String name(Map<Long, String> names, Long id) {
        return id == null ? null : names.get(id);
    }

    /** A child's 업무 is its parent's when it has none of its own, as in the live export. */
    @Override
    public void items(Chunk out, long projectId, ItemType type, Collection<Long> ids) {
        jdbc.sql("""
                select i.item_id, i.code, i.name, coalesce(i.biz_id, p.biz_id) as biz_id, i.system_id, i.owner_ids, i.status, i.origin,
                  p.code as parent_code, i.fields::text as fields
                from baseline_item i left join baseline_item p on p.baseline_id = i.baseline_id and p.item_id = i.parent_id
                where i.baseline_id = ? and i.item_type = ? and i.item_id = any(?)""")
                .param(baselineId).param(type.name()).param(longs(ids)).query(rs -> {
                    Map<String, Object> fields = mapReader.readValue(rs.getString("fields"));
                    long id = rs.getLong("item_id");
                    out.items.put(id, new ItemData(id, rs.getString("code"), rs.getString("name"), name(names.biz(), rs.getObject("biz_id", Long.class)),
                            name(names.systems(), rs.getObject("system_id", Long.class)), String.join(", ", ItemRepository.longs(rs, "owner_ids").stream().map(u -> name(names.users(), u)).toList()),
                            rs.getString("status"), rs.getString("origin"), rs.getString("parent_code"), fields));
                });
    }

    @Override
    public void userNames(Chunk out, Collection<Long> ids) {
        for (Long id : ids) {
            String n = names.users().get(id);
            if (n != null) out.userNames.put(id, n);
        }
    }

    @Override
    public void itemCodes(Chunk out, Collection<Long> ids) {
        if (ids.isEmpty()) return;
        jdbc.sql("select item_id, code from baseline_item where baseline_id = ? and item_id = any(?)").param(baselineId).param(longs(ids))
                .query(rs -> {
                    out.itemCodes.put(rs.getLong(1), rs.getString(2));
                });
    }

    /** A copied link's end is in the copy, or held only by its label (an 업무 the baseline left out). */
    @Override
    public void links(Chunk out, Collection<Long> ids, Collection<LinkType> types) {
        String[] typeNames = types.stream().map(Enum::name).toArray(String[]::new);
        Long[] arr = longs(ids);
        Set<Long> chunk = new HashSet<>(ids);
        jdbc.sql("""
                select l.link_type, l.from_id, l.to_id, coalesce(f.code, fe.code) as f_code, coalesce(t.code, te.code) as t_code
                from baseline_link l
                left join baseline_item f on f.baseline_id = l.baseline_id and f.item_id = l.from_id
                left join baseline_end fe on fe.baseline_id = l.baseline_id and fe.item_id = l.from_id
                left join baseline_item t on t.baseline_id = l.baseline_id and t.item_id = l.to_id
                left join baseline_end te on te.baseline_id = l.baseline_id and te.item_id = l.to_id
                where l.baseline_id = ? and l.link_type = any(?) and (l.from_id = any(?) or l.to_id = any(?))
                order by l.link_id""").param(baselineId).param(typeNames).param(arr).param(arr).query(rs -> {
                    LinkType type = LinkType.valueOf(rs.getString("link_type"));
                    long from = rs.getLong("from_id");
                    long to = rs.getLong("to_id");
                    if (chunk.contains(from)) out.ends.computeIfAbsent(from, k -> new ArrayList<>()).add(new Chunk.End(type, true, rs.getString("t_code")));
                    if (chunk.contains(to)) out.ends.computeIfAbsent(to, k -> new ArrayList<>()).add(new Chunk.End(type, false, rs.getString("f_code")));
                });
    }

    @Override
    public void reqItemLinks(Chunk out, Collection<Long> ids) {
        jdbc.sql("select to_id, count(*) from baseline_link where baseline_id = ? and link_type = 'REQ_ITEM' and to_id = any(?) group by to_id")
                .param(baselineId).param(longs(ids)).query(rs -> {
                    out.reqItemLinks.put(rs.getLong(1), rs.getInt(2));
                });
    }

    @Override
    public void openThreads(Chunk out, Collection<Long> ids) {
        throw new IllegalStateException("a baseline holds no comments");
    }

    @Override
    public void files(Chunk out, Collection<Long> ids) {
        throw new IllegalStateException("a baseline holds no files");
    }

    @Override
    public void impactSources(Chunk out, Collection<Long> ids) {
        throw new IllegalStateException("a baseline holds no 영향확인 flags");
    }

    @Override
    public void analysis(Chunk out, Collection<Long> ids) {
        throw new IllegalStateException("a baseline holds no 현행 분석 marks");
    }
}
