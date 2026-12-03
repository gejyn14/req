package req.excel;

import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.analysis.AnalysisService;
import req.baseline.BaselineLabels.FrozenNames;
import req.meta.ItemType;
import req.meta.LinkType;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectReader;
import tools.jackson.databind.json.JsonMapper;

/** The reads of one export chunk: every query takes the chunk's ids, so memory stays bounded by the chunk. */
@Repository
class ExportRepository implements ExportRows {

    /** A live item: not deleted, and for a child neither is its parent. */
    private static final String LIVE = "i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)";

    private final JdbcClient jdbc;
    private final ObjectReader mapReader;

    ExportRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.mapReader = json.readerFor(Map.class).with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);
    }

    private static Long[] longs(Collection<Long> c) {
        return c.toArray(Long[]::new);
    }

    /** The reads of a list as of the baseline, drawn with its frozen names. */
    ExportRows frozen(long baselineId, FrozenNames names) {
        return new FrozenExportRows(jdbc, mapReader, baselineId, names);
    }

    Optional<String> projectName(long projectId) {
        return jdbc.sql("select name from project where id = ?").param(projectId).query(String.class).optional();
    }

    /** The live items of the project and type among {@code ids}, with 업무, 현행 시스템 and 담당자 as names (a child's 업무 is its parent's). */
    @Override
    public void items(Chunk out, long projectId, ItemType type, Collection<Long> ids) {
        jdbc.sql("""
                select i.id, i.code, i.name, coalesce(b.name, pb.name) as biz, s.name as sys, (select string_agg(u.display_name, ', ' order by o.n) from unnest(i.owner_ids) with ordinality o(id, n)
                  join app_user u on u.id = o.id) as owner, i.status, i.origin,
                  p.code as parent_code, i.fields::text as fields
                from item i
                left join item p on p.id = i.parent_id
                left join biz b on b.id = i.biz_id
                left join biz pb on pb.id = p.biz_id
                left join current_system s on s.id = i.system_id
                where i.project_id = ? and i.item_type = ? and i.id = any(?) and\s""" + LIVE)
                .param(projectId).param(type.name()).param(longs(ids)).query(rs -> {
                    Map<String, Object> fields = mapReader.readValue(rs.getString("fields"));
                    long id = rs.getLong("id");
                    out.items.put(id, new ItemData(id, rs.getString("code"), rs.getString("name"), rs.getString("biz"), rs.getString("sys"),
                            rs.getString("owner"), rs.getString("status"), rs.getString("origin"), rs.getString("parent_code"), fields));
                });
    }

    @Override
    public void userNames(Chunk out, Collection<Long> ids) {
        if (ids.isEmpty()) return;
        jdbc.sql("select id, display_name from app_user where id = any(?)").param(longs(ids))
                .query(rs -> {
                    out.userNames.put(rs.getLong(1), rs.getString(2));
                });
    }

    @Override
    public void itemCodes(Chunk out, Collection<Long> ids) {
        if (ids.isEmpty()) return;
        jdbc.sql("select id, code from item where id = any(?)").param(longs(ids))
                .query(rs -> {
                    out.itemCodes.put(rs.getLong(1), rs.getString(2));
                });
    }

    /** The links of the items whose other end is live too, in link order, as codes at the other end. */
    @Override
    public void links(Chunk out, Collection<Long> ids, Collection<LinkType> types) {
        String[] names = types.stream().map(Enum::name).toArray(String[]::new);
        Long[] arr = longs(ids);
        jdbc.sql("""
                select l.link_type, l.from_id, l.to_id, f.code as f_code, t.code as t_code
                from link l join item f on f.id = l.from_id join item t on t.id = l.to_id
                left join item pf on pf.id = f.parent_id left join item pt on pt.id = t.parent_id
                where l.link_type = any(?) and (l.from_id = any(?) or l.to_id = any(?))
                  and f.deleted_at is null and t.deleted_at is null
                  and (f.parent_id is null or pf.deleted_at is null) and (t.parent_id is null or pt.deleted_at is null)
                order by l.id""").param(names).param(arr).param(arr).query(rs -> {
                    LinkType type = LinkType.valueOf(rs.getString("link_type"));
                    long from = rs.getLong("from_id");
                    long to = rs.getLong("to_id");
                    if (ids.contains(from)) out.ends.computeIfAbsent(from, k -> new java.util.ArrayList<>())
                            .add(new Chunk.End(type, true, rs.getString("t_code")));
                    if (ids.contains(to)) out.ends.computeIfAbsent(to, k -> new java.util.ArrayList<>())
                            .add(new Chunk.End(type, false, rs.getString("f_code")));
                });
    }

    /** How many live BA 요구사항 and IT 요건 link to each item (REQ_ITEM): the 구분 of a 현행 item reads 변경 then. */
    @Override
    public void reqItemLinks(Chunk out, Collection<Long> ids) {
        jdbc.sql("""
                select l.to_id, count(*) as n from link l join item f on f.id = l.from_id
                where l.link_type = 'REQ_ITEM' and l.to_id = any(?) and f.deleted_at is null group by l.to_id""")
                .param(longs(ids)).query(rs -> {
                    out.reqItemLinks.put(rs.getLong(1), rs.getInt(2));
                });
    }

    /** The open threads per item (the rule of CommentRepository: a thread counts while it has a live comment). */
    @Override
    public void openThreads(Chunk out, Collection<Long> ids) {
        jdbc.sql("""
                select t.item_id, count(*) as n from comment_thread t
                where t.item_id = any(?) and t.resolved_at is null
                  and exists (select 1 from comment c where c.thread_id = t.id and c.deleted_at is null)
                group by t.item_id""").param(longs(ids)).query(rs -> {
                    out.openThreads.put(rs.getLong(1), rs.getInt(2));
                });
    }

    /** The codes of the items whose change flagged each item for 영향확인, in code order. */
    @Override
    public void impactSources(Chunk out, Collection<Long> ids) {
        jdbc.sql("select f.item_id, s.code from impact_flag f join item s on s.id = f.source_id where f.item_id = any(?) order by f.item_id, s.code")
                .param(longs(ids)).query(rs -> {
                    out.impactSources.computeIfAbsent(rs.getLong(1), k -> new java.util.ArrayList<>()).add(rs.getString(2));
                });
    }

    @Override
    public void analysis(Chunk out, Collection<Long> ids) {
        jdbc.sql("select item_id, " + AnalysisService.UNREVIEWED_SQL + ", (select count(*) from jsonb_object_keys(proposals)) "
                + "from analysis_item where item_id = any(?)")
                .param(longs(ids)).query(rs -> {
                    if (rs.getBoolean(2)) out.unreviewed.add(rs.getLong(1));
                    if (rs.getInt(3) > 0) out.proposals.put(rs.getLong(1), rs.getInt(3));
                });
    }

    /** The item's own attachments not removed, oldest first. */
    @Override
    public void files(Chunk out, Collection<Long> ids) {
        jdbc.sql("select item_id, file_name from attachment where item_id = any(?) and removed_at is null order by id")
                .param(longs(ids)).query(rs -> {
                    out.files.computeIfAbsent(rs.getLong(1), k -> new java.util.ArrayList<>()).add(rs.getString(2));
                });
    }
}
