package req.baseline;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.item.ItemRepository;
import req.link.LinkView;
import req.matrix.LiveItems;
import req.meta.ItemType;
import req.meta.LinkType;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectReader;
import tools.jackson.databind.json.JsonMapper;

/** SQL for baseline, baseline_item and baseline_link, and the live reads a copy and a comparison take. */
@Repository
class BaselineRepository {

    /** A USER field of a template: its values are user ids the copy names. */
    record UserField(ItemType type, String key) {}

    /** {@code biz_names}: the frozen names of every 업무 then, read only for a baseline that covers some. */
    private static final String VIEW_COLS = "b.id, b.name, b.stage_id, s.name as stage_name, b.biz_ids, "
            + "case when b.biz_ids is not null then b.labels #>> '{names,biz}' end as biz_names, b.created_by, u.display_name, b.created_at, "
            + "b.item_count, b.link_count, b.document_count";
    private static final String VIEW_FROM = " from baseline b join app_user u on u.id = b.created_by join baseline_stage s on s.id = b.stage_id ";
    private static final String COPY_COLS = "item_type, code, name, biz_id, system_id, origin, owner_ids, status, parent_id, sort_key, fields, version, "
            + "created_by, updated_by, updated_at";
    private static final String COPY_FROM_ITEM = "i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_ids, i.status, i.parent_id, "
            + "i.sort_key, i.fields, i.version, i.created_by, i.updated_by, i.updated_at";
    private static final String DTO_COLS = "i.item_id as id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_ids, i.status, "
            + "i.parent_id, i.sort_key, i.fields::text as fields, i.version, i.created_by, i.updated_by, i.updated_at";

    private final JdbcClient jdbc;
    private final JsonMapper json;
    private final ObjectReader mapReader;

    BaselineRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
        this.mapReader = json.readerFor(Map.class).with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);
    }

    private static Instant instant(ResultSet rs, String col) throws SQLException {
        OffsetDateTime t = rs.getObject(col, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
    }

    private BaselineView view(ResultSet rs, int n) throws SQLException {
        return new BaselineView(rs.getLong("id"), rs.getString("name"), new BaselineView.Stage(rs.getLong("stage_id"), rs.getString("stage_name")),
                biz(rs), new BaselineView.UserRef(rs.getLong("created_by"), rs.getString("display_name")), instant(rs, "created_at"),
                rs.getInt("item_count"), rs.getInt("link_count"), rs.getInt("document_count"));
    }

    /** The 업무 a baseline covers, in the order they were picked, each by its name then; null: every 업무. */
    private List<BaselineView.BizRef> biz(ResultSet rs) throws SQLException {
        java.sql.Array ids = rs.getArray("biz_ids");
        if (ids == null) return null;
        String names = rs.getString("biz_names");
        Map<String, Object> byId = names == null ? Map.of() : mapReader.readValue(names);
        List<BaselineView.BizRef> out = new ArrayList<>();
        for (Long id : (Long[]) ids.getArray()) out.add(new BaselineView.BizRef(id, String.valueOf(byId.getOrDefault(String.valueOf(id), ""))));
        return out;
    }

    private ItemDto dto(ResultSet rs, int n) throws SQLException {
        return dto(rs, "");
    }

    /** The item in the columns named {@code prefix + DTO column}; null when its id is. */
    private ItemDto dto(ResultSet rs, String prefix) throws SQLException {
        if (rs.getObject(prefix + "id") == null) return null;
        Map<String, Object> fields = mapReader.readValue(rs.getString(prefix + "fields"));
        return new ItemDto(rs.getLong(prefix + "id"), ItemType.valueOf(rs.getString(prefix + "item_type")), rs.getString(prefix + "code"),
                rs.getString(prefix + "name"), rs.getObject(prefix + "biz_id", Long.class), rs.getObject(prefix + "system_id", Long.class),
                rs.getString(prefix + "origin"), ItemRepository.longs(rs, prefix + "owner_ids"), rs.getString(prefix + "status"),
                rs.getObject(prefix + "parent_id", Long.class), rs.getString(prefix + "sort_key"), fields, rs.getLong(prefix + "version"),
                rs.getLong(prefix + "created_by"), rs.getLong(prefix + "updated_by"), instant(rs, prefix + "updated_at"));
    }

    // ---- taking one

    boolean projectExists(long projectId) {
        return jdbc.sql("select exists (select 1 from project where id = ?)").param(projectId).query(Boolean.class).single();
    }

    /** {@code bizIds} null: every 업무. Throws DuplicateKeyException when the project has a baseline of that name. */
    long insert(long projectId, String name, long stageId, List<Long> bizIds, long userId, Instant at) {
        return jdbc.sql("insert into baseline (project_id, name, stage_id, biz_ids, created_by, created_at, item_count, link_count, labels) "
                + "values (?, ?, ?, cast(? as bigint[]), ?, ?, 0, 0, '{}') returning id")
                .param(projectId).param(name).param(stageId).param(bizIds == null ? null : bizIds.toArray(Long[]::new)).param(userId)
                .param(at.atOffset(ZoneOffset.UTC)).query(Long.class).single();
    }

    /**
     * Copies the project's live items (a child's parent live too) of these 업무, null for every 업무; how many. A child row
     * goes with its parent, whatever 업무 it names itself.
     */
    int copyItems(long baselineId, long projectId, List<Long> bizIds) {
        String sql = "insert into baseline_item (baseline_id, item_id, " + COPY_COLS + ") select ?, i.id, " + COPY_FROM_ITEM
                + " from " + LiveItems.FROM + " where " + LiveItems.WHERE;
        if (bizIds == null) return jdbc.sql(sql).param(baselineId).param(projectId).update();
        return jdbc.sql(sql + " and (case when i.parent_id is null then i.biz_id else (select q.biz_id from item q where q.id = i.parent_id) end) = any(?)")
                .param(baselineId).param(projectId).param(bizIds.toArray(Long[]::new)).update();
    }

    /** Which of these ids are the project's 업무. */
    List<Long> bizOf(long projectId, List<Long> ids) {
        return jdbc.sql("select id from biz where project_id = ? and id = any(?)").param(projectId).param(ids.toArray(Long[]::new)).query(Long.class)
                .list();
    }

    /**
     * Lets the planner count a copy's rows (ANALYZE samples this transaction's own). Until autovacuum gets there, a new
     * baseline_id reads as one row, and a join over both ends' copies (the link copy, the frozen reads) can plan a loop
     * over both: the second 기준선 of 50,050 items ran for minutes. The one column keeps it near 20 ms.
     */
    void analyze(String table) {
        jdbc.sql("analyze " + table + " (baseline_id)").update();
    }

    /** Copies the project's links whose two ends the copy holds; how many. */
    int copyLinks(long baselineId, long projectId) {
        return jdbc.sql("""
                insert into baseline_link (baseline_id, link_id, link_type, from_id, to_id, attrs)
                select ?, l.id, l.link_type, l.from_id, l.to_id, l.attrs from link l
                where l.project_id = ?
                  and exists (select 1 from baseline_item f where f.baseline_id = ? and f.item_id = l.from_id)
                  and exists (select 1 from baseline_item t where t.baseline_id = ? and t.item_id = l.to_id)""")
                .param(baselineId).param(projectId).param(baselineId).param(baselineId).update();
    }

    /**
     * Copies the links from or to a copied item whose other end is live and not in the copy (an item of an 업무 the
     * baseline left out), then that end's code, type and name; how many links.
     */
    int copyCrossingLinks(long baselineId) {
        String half = """
                select ?, l.id, l.link_type, l.from_id, l.to_id, l.attrs
                from baseline_item k join link l on l.FROM = k.item_id join item o on o.id = l.TO
                where k.baseline_id = ? and o.deleted_at is null
                  and not exists (select 1 from item op where op.id = o.parent_id and op.deleted_at is not null)
                  and not exists (select 1 from baseline_item x where x.baseline_id = ? and x.item_id = o.id)""";
        int links = jdbc.sql("insert into baseline_link (baseline_id, link_id, link_type, from_id, to_id, attrs) "
                        + half.replace("FROM", "from_id").replace("TO", "to_id") + " union all " + half.replace("FROM", "to_id").replace("TO", "from_id"))
                .param(baselineId).param(baselineId).param(baselineId).param(baselineId).param(baselineId).param(baselineId).update();
        if (links > 0) {
            jdbc.sql("""
                    insert into baseline_end (baseline_id, item_id, item_type, code, name)
                    select ?, o.id, o.item_type, o.code, o.name from item o
                    where o.id in (select l.from_id from baseline_link l where l.baseline_id = ? union select l.to_id from baseline_link l where l.baseline_id = ?)
                      and not exists (select 1 from baseline_item x where x.baseline_id = ? and x.item_id = o.id)""")
                    .param(baselineId).param(baselineId).param(baselineId).param(baselineId).update();
        }
        return links;
    }

    /**
     * Keeps the documents of the copied items as they are: the latest kept snapshot by reference, the last update stored
     * after it, and the readable copy with its markdown and drawing; how many. The updates after the snapshot are copied
     * apart ({@link #copyDocumentUpdates}): a later compaction lets the document's own go.
     */
    int copyDocuments(long baselineId) {
        return jdbc.sql("""
                insert into baseline_doc (baseline_id, item_id, snapshot_id, seq, readable, text, markdown, drawing, readable_seq)
                select bi.baseline_id, d.item_id, s.id,
                  coalesce((select max(u.seq) from doc_update u where u.item_id = d.item_id and u.seq > coalesce(s.seq, 0)), s.seq, 0),
                  d.readable, d.text, d.markdown, d.drawing, d.readable_seq
                from baseline_item bi join doc d on d.item_id = bi.item_id
                left join lateral (select x.id, x.seq from doc_snapshot x where x.item_id = d.item_id order by x.seq desc limit 1) s on true
                where bi.baseline_id = ?
                  and (d.readable is not null or s.id is not null or exists (select 1 from doc_update u where u.item_id = d.item_id))""")
                .param(baselineId).update();
    }

    /** The updates each kept document holds after its snapshot. */
    void copyDocumentUpdates(long baselineId) {
        jdbc.sql("""
                insert into baseline_doc_update (baseline_id, item_id, seq, data)
                select bd.baseline_id, u.item_id, u.seq, u.data
                from baseline_doc bd left join doc_snapshot s on s.id = bd.snapshot_id
                join doc_update u on u.item_id = bd.item_id and u.seq > coalesce(s.seq, 0) and u.seq <= bd.seq
                where bd.baseline_id = ?""")
                .param(baselineId).update();
    }

    Map<Long, String> bizNames(long projectId) {
        return names(jdbc.sql("select id, name from biz where project_id = ? order by id").param(projectId));
    }

    Map<Long, String> systemNames(long projectId) {
        return names(jdbc.sql("select id, name from current_system where project_id = ? order by id").param(projectId));
    }

    /** The users the copy names: 담당자, and the values of {@code userFields}. */
    Map<Long, String> userNames(long baselineId, Collection<UserField> userFields) {
        StringBuilder ids = new StringBuilder("select unnest(owner_ids) from baseline_item where baseline_id = ?");
        List<Object> params = new ArrayList<>(List.of(baselineId));
        for (UserField f : userFields) {
            ids.append(" union select (fields->>?)::bigint from baseline_item where baseline_id = ? and item_type = ? and jsonb_typeof(fields->?) = 'number'");
            params.addAll(List.of(f.key(), baselineId, f.type().name(), f.key()));
        }
        var spec = jdbc.sql("select id, display_name from app_user where id in (" + ids + ") order by id");
        for (Object p : params) spec = spec.param(p);
        return names(spec);
    }

    private static Map<Long, String> names(JdbcClient.StatementSpec spec) {
        Map<Long, String> out = new LinkedHashMap<>();
        spec.query(rs -> {
            out.put(rs.getLong(1), rs.getString(2));
        });
        return out;
    }

    void finish(long baselineId, int items, int links, int documents, BaselineLabels labels) {
        jdbc.sql("update baseline set item_count = ?, link_count = ?, document_count = ?, labels = ?::jsonb where id = ?")
                .param(items).param(links).param(documents).param(json.writeValueAsString(labels)).param(baselineId).update();
    }

    // ---- 단계

    /** The project's 단계 in order, each with how many baselines stand for it. */
    List<BaselineStage> stages(long projectId) {
        return jdbc.sql("""
                select s.id, s.name, s.position, (select count(*) from baseline b where b.stage_id = s.id) as baselines
                from baseline_stage s where s.project_id = ? order by s.position, s.id""")
                .param(projectId).query((rs, n) -> new BaselineStage(rs.getLong(1), rs.getString(2), rs.getInt(3), rs.getInt(4))).list();
    }

    /** Those names, in order, after the project's 단계; a name it has is left alone. */
    void addStages(long projectId, List<String> names) {
        for (String name : names) {
            jdbc.sql("""
                    insert into baseline_stage (project_id, name, position)
                    values (?, ?, (select coalesce(max(position), 0) + 1 from baseline_stage where project_id = ?)) on conflict do nothing""")
                    .param(projectId).param(name).param(projectId).update();
        }
    }

    /** Last in the list. Throws DuplicateKeyException when the project has a 단계 of that name. */
    long insertStage(long projectId, String name) {
        return jdbc.sql("""
                insert into baseline_stage (project_id, name, position)
                values (?, ?, (select coalesce(max(position), 0) + 1 from baseline_stage where project_id = ?)) returning id""")
                .param(projectId).param(name).param(projectId).query(Long.class).single();
    }

    /** False: the project has no such 단계. Throws DuplicateKeyException on a name another has. */
    boolean renameStage(long projectId, long stageId, String name) {
        return jdbc.sql("update baseline_stage set name = ? where id = ? and project_id = ?").param(name).param(stageId).param(projectId).update() == 1;
    }

    /** False: the project has no such 단계, or a baseline stands for it. */
    boolean deleteUnusedStage(long projectId, long stageId) {
        return jdbc.sql("delete from baseline_stage s where s.id = ? and s.project_id = ? and not exists (select 1 from baseline b where b.stage_id = s.id)")
                .param(stageId).param(projectId).update() == 1;
    }

    // ---- kept documents

    /** The updates that rebuild a document as the baseline kept it, in order: its snapshot, then the rest. Empty: it kept none. */
    List<byte[]> documentState(long baselineId, long itemId) {
        List<byte[]> out = new ArrayList<>();
        jdbc.sql("""
                select s.data, 0 as seq from baseline_doc bd join doc_snapshot s on s.id = bd.snapshot_id where bd.baseline_id = ? and bd.item_id = ?
                union all
                select u.data, u.seq from baseline_doc_update u where u.baseline_id = ? and u.item_id = ?
                order by seq""")
                .param(baselineId).param(itemId).param(baselineId).param(itemId).query(rs -> {
                    out.add(rs.getBytes(1));
                });
        return out;
    }

    // ---- reading

    List<BaselineView> list(long projectId) {
        return jdbc.sql("select " + VIEW_COLS + VIEW_FROM + "where b.project_id = ? order by b.created_at desc, b.id desc").param(projectId)
                .query(this::view).list();
    }

    Optional<BaselineView> find(long projectId, long baselineId) {
        return jdbc.sql("select " + VIEW_COLS + VIEW_FROM + "where b.id = ? and b.project_id = ?").param(baselineId).param(projectId)
                .query(this::view).optional();
    }

    /** The project's newest baseline that stands for the 단계 of that name. */
    Optional<Long> newestOfStage(long projectId, String stage) {
        return jdbc.sql("select b.id from baseline b join baseline_stage s on s.id = b.stage_id where b.project_id = ? and s.name = ? "
                + "order by b.created_at desc, b.id desc limit 1").param(projectId).param(stage).query(Long.class).optional();
    }

    /**
     * Those of the items a 기준선 of the project keeps whose 단계 is {@code stage} or one after it in the project's list: the
     * items whose design was confirmed then. None when the list has no 단계 of that name.
     */
    List<Long> keptSince(long projectId, String stage, Collection<Long> itemIds) {
        if (itemIds.isEmpty()) return List.of();
        return jdbc.sql("""
                select x.id from unnest(?::bigint[]) x(id)
                where exists (
                  select 1 from baseline b
                    join baseline_stage s on s.id = b.stage_id
                    join baseline_stage d on d.project_id = b.project_id and d.name = ?
                    join baseline_item k on k.baseline_id = b.id and k.item_id = x.id
                  where b.project_id = ? and s.position >= d.position)""")
                .param(itemIds.toArray(Long[]::new)).param(stage).param(projectId).query(Long.class).list();
    }

    /** For each live 프로그램 of the project, how many of {@code used} it is linked to by USES, either way; one using none is left out. */
    Map<Long, Integer> programsUsing(long projectId, Collection<Long> used) {
        Map<Long, Integer> out = new HashMap<>();
        if (used.isEmpty()) return out;
        Long[] arr = used.toArray(Long[]::new);
        jdbc.sql("""
                select u.program, count(distinct u.used) from (
                  select l.from_id as program, l.to_id as used from link l where l.link_type = 'USES' and l.to_id = any(?)
                  union all
                  select l.to_id, l.from_id from link l where l.link_type = 'USES' and l.from_id = any(?)) u
                join item p on p.id = u.program and p.item_type = 'PROGRAM' and p.project_id = ? and p.deleted_at is null
                group by u.program""").param(arr).param(arr).param(projectId).query(rs -> {
                    out.put(rs.getLong(1), rs.getInt(2));
                });
        return out;
    }

    Optional<Long> projectOf(long baselineId) {
        return jdbc.sql("select project_id from baseline where id = ?").param(baselineId).query(Long.class).optional();
    }

    Optional<BaselineLabels> labels(long projectId, long baselineId) {
        return jdbc.sql("select labels::text from baseline where id = ? and project_id = ?").param(baselineId).param(projectId)
                .query(String.class).optional().map(s -> json.readValue(s, BaselineLabels.class));
    }

    /** One type's copied items in list order; a child type's grouped by parent in the parents' order. */
    List<ItemDto> items(long baselineId, ItemType type) {
        if (type.kind() == ItemType.Kind.CHILD) {
            return jdbc.sql("select " + DTO_COLS + " from baseline_item i join baseline_item p on p.baseline_id = i.baseline_id and p.item_id = i.parent_id "
                    + "where i.baseline_id = ? and i.item_type = ? order by p.sort_key, p.item_id, i.sort_key, i.item_id")
                    .param(baselineId).param(type.name()).query(this::dto).list();
        }
        return jdbc.sql("select " + DTO_COLS + " from baseline_item i where i.baseline_id = ? and i.item_type = ? order by i.sort_key, i.item_id")
                .param(baselineId).param(type.name()).query(this::dto).list();
    }

    /** One parent's copied children of the type, in list order. */
    List<ItemDto> children(long baselineId, ItemType type, long parentId) {
        return jdbc.sql("select " + DTO_COLS + " from baseline_item i where i.baseline_id = ? and i.parent_id = ? and i.item_type = ? "
                + "order by i.sort_key, i.item_id").param(baselineId).param(parentId).param(type.name()).query(this::dto).list();
    }

    Optional<ItemDto> item(long baselineId, long itemId) {
        return jdbc.sql("select " + DTO_COLS + " from baseline_item i where i.baseline_id = ? and i.item_id = ?").param(baselineId).param(itemId)
                .query(this::dto).optional();
    }

    /**
     * Copied links with an end of the type, each once: from the type's items, then to them from an item of another type
     * or from an end the copy holds only by its label. In link id order: a frozen cell lists its chips in the order the
     * links come.
     */
    List<LinkView> links(long baselineId, ItemType type) {
        return jdbc.sql("""
                select l.link_id, l.link_type, l.from_id, l.to_id, l.attrs::text as attrs
                from baseline_item i join baseline_link l on l.baseline_id = i.baseline_id and l.from_id = i.item_id
                where i.baseline_id = ? and i.item_type = ?
                union all
                select l.link_id, l.link_type, l.from_id, l.to_id, l.attrs::text as attrs
                from baseline_item i join baseline_link l on l.baseline_id = i.baseline_id and l.to_id = i.item_id
                  left join baseline_item f on f.baseline_id = l.baseline_id and f.item_id = l.from_id
                where i.baseline_id = ? and i.item_type = ? and (f.item_id is null or f.item_type <> i.item_type)""")
                .param(baselineId).param(type.name()).param(baselineId).param(type.name())
                .query((rs, n) -> new LinkView(rs.getLong("link_id"), LinkType.valueOf(rs.getString("link_type")), rs.getLong("from_id"),
                        rs.getLong("to_id"), mapReader.readValue(rs.getString("attrs"))))
                .list().stream().sorted(Comparator.comparingLong(LinkView::id)).toList();
    }

    /** Code and name of the copied items among {@code ids}, and of the link ends the copy holds only by their label. */
    List<ItemLabel> labels(long baselineId, Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        Long[] arr = ids.toArray(Long[]::new);
        return jdbc.sql("select item_id, item_type, code, name from baseline_item where baseline_id = ? and item_id = any(?) "
                        + "union all select item_id, item_type, code, name from baseline_end where baseline_id = ? and item_id = any(?)")
                .param(baselineId).param(arr).param(baselineId).param(arr)
                .query((rs, n) -> new ItemLabel(rs.getLong(1), ItemType.valueOf(rs.getString(2)), rs.getString(3), rs.getString(4))).list();
    }

    /** The ends among {@code ids} the copy holds only by their label, and whether each is live now. */
    List<BaselineList.Outside> outside(long baselineId, Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("select e.item_id, " + LIVE_NOW + " from baseline_end e left join item i on i.id = e.item_id "
                        + "where e.baseline_id = ? and e.item_id = any(?) order by e.item_id")
                .param(baselineId).param(ids.toArray(Long[]::new)).query((rs, n) -> new BaselineList.Outside(rs.getLong(1), rs.getBoolean(2))).list();
    }

    /** Whether item {@code i} (left joined) is live: there, not in 휴지통, nor its parent. */
    private static final String LIVE_NOW = "(i.id is not null and i.deleted_at is null and not exists (select 1 from item ip where ip.id = i.parent_id "
            + "and ip.deleted_at is not null))";

    void delete(long baselineId) {
        jdbc.sql("delete from baseline where id = ?").param(baselineId).update();
    }

    // ---- the live side of a comparison

    Optional<Long> itemProject(long itemId) {
        return jdbc.sql("select project_id from item where id = ?").param(itemId).query(Long.class).optional();
    }

    /** The item when it is live (and its parent, for a child). */
    Optional<ItemDto> liveItem(long itemId) {
        return jdbc.sql("select i.id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_ids, i.status, i.parent_id, i.sort_key, "
                + "i.fields::text as fields, i.version, i.created_by, i.updated_by, i.updated_at from " + LiveItems.FROM
                + " where i.id = ? and i.deleted_at is null and p.id is null")
                .param(itemId).query(this::dto).optional();
    }

    // ---- two points of a list (a baseline's copy, or null: the live tables)

    /** One item at both points: {@code older} null when it was added between them, {@code newer} null when it went. */
    record ItemPair(ItemDto older, ItemDto newer) {}

    /**
     * A document as one point holds it. {@code readable}: its readable copy's doc as JSON (null: none came);
     * {@code drawing}: the drawing a copy saw (null: no copy has said); {@code seq}: the last update it holds.
     */
    record DocSide(String readable, String drawing, long seq) {}

    /** A document at both points; a side is null when that point holds no document of the item. */
    record DocPair(long itemId, DocSide older, DocSide newer) {}

    /** A link at one point only, seen from one of its ends: {@code added} when only the newer point holds it. */
    record LinkEnd(long linkId, long endId, boolean added) {}

    /**
     * A link that touches an item, with its other end as that point holds it: {@code outside} when that end is of an 업무
     * the baseline left out (it holds it only by its label); {@code live} when the end is live now.
     */
    record ItemLink(long id, LinkType type, boolean outgoing, ItemLabel other, boolean outside, boolean live) {}

    private static final String SIDE_COLS = "id, item_type, code, name, biz_id, system_id, origin, owner_ids, status, parent_id, sort_key, fields, version, "
            + "created_by, updated_by, updated_at";
    private static final String LIVE_OF_TYPE = LiveItems.WHERE + " and i.item_type = ?";

    /** The type's items at a point, in {@link #SIDE_COLS}; binds {@link #params}. */
    private static String itemsAt(Long baselineId) {
        if (baselineId != null) {
            return "select item_id as " + SIDE_COLS + " from baseline_item where baseline_id = ? and item_type = ?";
        }
        return "select i.id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_ids, i.status, i.parent_id, i.sort_key, i.fields, "
                + "i.version, i.created_by, i.updated_by, i.updated_at from " + LiveItems.FROM + " where " + LIVE_OF_TYPE;
    }

    /** The type's documents at a point: item_id, readable, drawing, seq; binds {@link #params}. */
    private static String docsAt(Long baselineId) {
        if (baselineId != null) {
            return "select bd.item_id, bd.readable, bd.drawing, bd.seq from baseline_doc bd join baseline_item bi on bi.baseline_id = bd.baseline_id "
                    + "and bi.item_id = bd.item_id where bd.baseline_id = ? and bi.item_type = ?";
        }
        return "select d.item_id, d.readable, d.drawing, " + LIVE_HEAD + " as seq from doc d join " + LiveItems.FROM + " on i.id = d.item_id where "
                + LIVE_OF_TYPE;
    }

    /** The last update stored of document {@code d}: the newest update, else the newest snapshot's. */
    private static final String LIVE_HEAD = "coalesce((select max(u.seq) from doc_update u where u.item_id = d.item_id), "
            + "(select max(s.seq) from doc_snapshot s where s.item_id = d.item_id), 0)";

    private static List<Object> params(Long baselineId, long projectId, ItemType type) {
        return List.of(baselineId != null ? baselineId : projectId, type.name());
    }

    private static String prefixed(String alias) {
        StringBuilder b = new StringBuilder();
        for (String c : SIDE_COLS.split(", ")) {
            if (!b.isEmpty()) b.append(", ");
            b.append(alias).append('.').append(c).append(c.equals("fields") ? "::text" : "").append(" as ").append(alias).append('_').append(c);
        }
        return b.toString();
    }

    /**
     * The type's items that differ between two points, or are at only one: a core cell or the fields JSON differ (a rich
     * text only restyled is among them; the caller compares by text).
     */
    List<ItemPair> differingItems(long projectId, ItemType type, Long older, Long newer) {
        var spec = jdbc.sql("select " + prefixed("a") + ", " + prefixed("b") + " from (" + itemsAt(older) + ") a full join (" + itemsAt(newer)
                + ") b on b.id = a.id where " + DIFFERS);
        for (Object p : params(older, projectId, type)) spec = spec.param(p);
        for (Object p : params(newer, projectId, type)) spec = spec.param(p);
        return spec.query((rs, n) -> new ItemPair(dto(rs, "a_"), dto(rs, "b_"))).list();
    }

    /** A row at one point only, or whose core cells, parent or fields JSON differ between {@code a} and {@code b}. */
    private static final String DIFFERS = "a.id is null or b.id is null"
            + " or (a.code, a.name, a.biz_id, a.system_id, a.origin, a.owner_ids, a.status, a.parent_id)"
            + " is distinct from (b.code, b.name, b.biz_id, b.system_id, b.origin, b.owner_ids, b.status, b.parent_id) or a.fields <> b.fields";

    /** One item's children that differ between a baseline and now, or are at only one, in list order. */
    List<ItemPair> differingChildren(long projectId, long parentId, long baselineId) {
        return jdbc.sql("select " + prefixed("a") + ", " + prefixed("b") + " from (select item_id as " + SIDE_COLS
                        + " from baseline_item where baseline_id = ? and parent_id = ?) a full join ("
                        + "select i.id, i.item_type, i.code, i.name, i.biz_id, i.system_id, i.origin, i.owner_ids, i.status, i.parent_id, i.sort_key, "
                        + "i.fields, i.version, i.created_by, i.updated_by, i.updated_at from " + LiveItems.FROM + " where " + LiveItems.WHERE
                        + " and i.parent_id = ?) b on b.id = a.id where " + DIFFERS
                        + " order by coalesce(a.sort_key, b.sort_key), coalesce(a.id, b.id)")
                .param(baselineId).param(parentId).param(projectId).param(parentId)
                .query((rs, n) -> new ItemPair(dto(rs, "a_"), dto(rs, "b_"))).list();
    }

    /**
     * The links one point holds and the other does not, each seen from its ends of the type (a link between two of the
     * type comes twice). A point holds a link with an end it holds: a baseline's copy, or two live items.
     */
    List<LinkEnd> differingLinks(long projectId, ItemType type, Long older, Long newer) {
        var spec = jdbc.sql("select coalesce(a.link_id, b.link_id) as link_id, coalesce(a.end_id, b.end_id) as end_id, a.link_id is null as added "
                + "from (" + linkEndsAt(older) + ") a full join (" + linkEndsAt(newer) + ") b on b.link_id = a.link_id "
                + "and b.end_id = a.end_id where a.link_id is null or b.link_id is null");
        for (Long point : new Long[] {older, newer}) {
            for (int side = 0; side < 2; side++) for (Object p : params(point, projectId, type)) spec = spec.param(p);
        }
        return spec.query((rs, n) -> new LinkEnd(rs.getLong("link_id"), rs.getLong("end_id"), rs.getBoolean("added"))).list();
    }

    /** link_id and end_id of each link with an end of the type at a point, once per such end; binds {@link #params} twice. */
    private static String linkEndsAt(Long baselineId) {
        if (baselineId != null) {
            return "select l.link_id, i.item_id as end_id from baseline_item i join baseline_link l on l.baseline_id = i.baseline_id "
                    + "and l.from_id = i.item_id where i.baseline_id = ? and i.item_type = ? "
                    + "union all select l.link_id, i.item_id from baseline_item i join baseline_link l on l.baseline_id = i.baseline_id "
                    + "and l.to_id = i.item_id where i.baseline_id = ? and i.item_type = ?";
        }
        return "select l.id as link_id, i.id as end_id from " + LiveItems.FROM + " join link l on l.from_id = i.id " + LIVE_OTHER
                + "l.to_id where " + LIVE_OF_TYPE + LIVE_OTHER_WHERE
                + " union all select l.id, i.id from " + LiveItems.FROM + " join link l on l.to_id = i.id " + LIVE_OTHER + "l.from_id "
                + "where " + LIVE_OF_TYPE + LIVE_OTHER_WHERE;
    }

    /** The other end of a live link, live itself (not in 휴지통, nor its parent). */
    private static final String LIVE_OTHER = "join item o on o.id = ";
    private static final String LIVE_OTHER_WHERE = " and o.deleted_at is null and not exists (select 1 from item op where op.id = o.parent_id "
            + "and op.deleted_at is not null)";

    /** The links the baseline copied with the item at an end, the other end as the copy holds it: an item, or a label. */
    List<ItemLink> keptLinks(long baselineId, long itemId) {
        return jdbc.sql("select l.link_id, l.link_type, l.from_id = ? as outgoing, coalesce(o.item_id, e.item_id), coalesce(o.item_type, e.item_type), "
                        + "coalesce(o.code, e.code), coalesce(o.name, e.name), e.item_id is not null, " + LIVE_NOW + " from baseline_link l "
                        + "left join baseline_item o on o.baseline_id = l.baseline_id and o.item_id = case when l.from_id = ? then l.to_id else l.from_id end "
                        + "left join baseline_end e on e.baseline_id = l.baseline_id and e.item_id = case when l.from_id = ? then l.to_id else l.from_id end "
                        + "left join item i on i.id = coalesce(o.item_id, e.item_id) where l.baseline_id = ? and (l.from_id = ? or l.to_id = ?)")
                .param(itemId).param(itemId).param(itemId).param(baselineId).param(itemId).param(itemId)
                .query((rs, n) -> new ItemLink(rs.getLong(1), LinkType.valueOf(rs.getString(2)), rs.getBoolean(3), label(rs), rs.getBoolean(8),
                        rs.getBoolean(9))).list();
    }

    /** The live links with the item at an end and the other end live, as it is now, by the 업무 of that end (a child's: its parent's). */
    List<ItemLink> liveLinks(long itemId, BaselineView baseline) {
        return jdbc.sql("select l.id, l.link_type, l.from_id = ? as outgoing, o.id, o.item_type, o.code, o.name, "
                        + "coalesce((select q.biz_id from item q where q.id = o.parent_id), o.biz_id) from link l "
                        + LIVE_OTHER + "case when l.from_id = ? then l.to_id else l.from_id end where (l.from_id = ? or l.to_id = ?)" + LIVE_OTHER_WHERE)
                .param(itemId).param(itemId).param(itemId).param(itemId)
                .query((rs, n) -> new ItemLink(rs.getLong(1), LinkType.valueOf(rs.getString(2)), rs.getBoolean(3), label(rs),
                        !baseline.covers(rs.getObject(8, Long.class)), true)).list();
    }

    private static ItemLabel label(ResultSet rs) throws SQLException {
        return new ItemLabel(rs.getLong(4), ItemType.valueOf(rs.getString(5)), rs.getString(6), rs.getString(7));
    }

    /** The type's documents whose readable copy, drawing or last update differ between two points, or that are at only one. */
    List<DocPair> differingDocuments(long projectId, ItemType type, Long older, Long newer) {
        var spec = jdbc.sql("""
                select coalesce(a.item_id, b.item_id) as item_id,
                  a.item_id is not null as a_has, a.readable::text as a_readable, a.drawing::text as a_drawing, a.seq as a_seq,
                  b.item_id is not null as b_has, b.readable::text as b_readable, b.drawing::text as b_drawing, b.seq as b_seq
                from (""" + docsAt(older) + ") a full join (" + docsAt(newer) + """
                ) b on b.item_id = a.item_id
                where a.item_id is null or b.item_id is null or a.readable is distinct from b.readable or a.drawing is distinct from b.drawing
                  or a.seq <> b.seq""");
        for (Object p : params(older, projectId, type)) spec = spec.param(p);
        for (Object p : params(newer, projectId, type)) spec = spec.param(p);
        return spec.query((rs, n) -> new DocPair(rs.getLong("item_id"), docSide(rs, "a_"), docSide(rs, "b_"))).list();
    }

    private static DocSide docSide(ResultSet rs, String prefix) throws SQLException {
        if (!rs.getBoolean(prefix + "has")) return null;
        return new DocSide(rs.getString(prefix + "readable"), rs.getString(prefix + "drawing"), rs.getLong(prefix + "seq"));
    }

    /** The item's document as the baseline kept it. */
    Optional<DocSide> keptDocument(long baselineId, long itemId) {
        return jdbc.sql("select readable::text, drawing::text, seq from baseline_doc where baseline_id = ? and item_id = ?")
                .param(baselineId).param(itemId).query((rs, n) -> new DocSide(rs.getString(1), rs.getString(2), rs.getLong(3))).optional();
    }

    /** Those of {@code ids} the baseline copied, by id. */
    Map<Long, ItemDto> keptItems(long baselineId, Collection<Long> ids) {
        Map<Long, ItemDto> out = new LinkedHashMap<>();
        if (ids.isEmpty()) return out;
        jdbc.sql("select " + DTO_COLS + " from baseline_item i where i.baseline_id = ? and i.item_id = any(?)").param(baselineId)
                .param(ids.toArray(Long[]::new)).query(this::dto).list().forEach(d -> out.put(d.id(), d));
        return out;
    }

    /** The copied children of those parents, in list order. */
    List<ItemDto> keptChildren(long baselineId, Collection<Long> parentIds) {
        if (parentIds.isEmpty()) return List.of();
        return jdbc.sql("select " + DTO_COLS + " from baseline_item i where i.baseline_id = ? and i.parent_id = any(?) order by i.parent_id, i.sort_key, i.item_id")
                .param(baselineId).param(parentIds.toArray(Long[]::new)).query(this::dto).list();
    }

    /** The documents of those items the baseline kept, by item id. */
    Map<Long, DocSide> keptDocuments(long baselineId, Collection<Long> ids) {
        Map<Long, DocSide> out = new HashMap<>();
        if (ids.isEmpty()) return out;
        jdbc.sql("select item_id, readable::text, drawing::text, seq from baseline_doc where baseline_id = ? and item_id = any(?)").param(baselineId)
                .param(ids.toArray(Long[]::new)).query(rs -> {
                    out.put(rs.getLong(1), new DocSide(rs.getString(2), rs.getString(3), rs.getLong(4)));
                });
        return out;
    }

    /** The documents of those items as they are now, by item id. */
    Map<Long, DocSide> liveDocuments(Collection<Long> ids) {
        Map<Long, DocSide> out = new HashMap<>();
        if (ids.isEmpty()) return out;
        jdbc.sql("select d.item_id, d.readable::text, d.drawing::text, " + LIVE_HEAD + " from doc d where d.item_id = any(?)")
                .param(ids.toArray(Long[]::new)).query(rs -> {
                    out.put(rs.getLong(1), new DocSide(rs.getString(2), rs.getString(3), rs.getLong(4)));
                });
        return out;
    }

    /** The item's document as it is now. */
    Optional<DocSide> liveDocument(long itemId) {
        return jdbc.sql("select d.readable::text, d.drawing::text, " + LIVE_HEAD + " from doc d where d.item_id = ?").param(itemId)
                .query((rs, n) -> new DocSide(rs.getString(1), rs.getString(2), rs.getLong(3))).optional();
    }
}
