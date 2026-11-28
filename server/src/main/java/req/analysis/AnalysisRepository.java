package req.analysis;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.jdbc.core.SqlParameterValue;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.ItemType;
import tools.jackson.databind.json.JsonMapper;

/** The runs of 현행 분석 files, what they wrote into each item, and the named versions of documents. */
@Repository
class AnalysisRepository {

    private static final JsonMapper JSON = JsonMapper.shared();

    /** A live top-level item of a code. */
    record Existing(long id, String code, Long bizId) {}

    /** A live child row of a parent. */
    record ChildRow(long id, long parentId, String code) {}

    /** One run. {@code problems}: a check's, as JSON; {@code summary}: what a finished run did, as JSON. */
    record Run(long id, long projectId, long userId, String userName, String fileName, String label, String state, String phase, int total,
            int done, Instant startedAt, Instant finishedAt, String summary, String problems, String error) {}

    /** What the import wrote into one item (see V37); {@code made}: the import created it (V52). */
    record Prov(long itemId, long projectId, ItemType type, long runId, Long reviewedBy, Instant reviewedAt, Map<String, Object> seen,
            Map<String, Object> wrote, Map<String, Object> proposals, Long docSeq, String docHash, boolean made) {

        boolean reviewed() {
            return reviewedAt != null;
        }
    }

    record Named(long id, long itemId, String name, Long runId, long madeBy, String madeByName, Instant madeAt, int bytes) {}

    private final JdbcClient jdbc;

    AnalysisRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    private static OffsetDateTime utc(Instant t) {
        return t == null ? null : t.atOffset(ZoneOffset.UTC);
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        Timestamp t = rs.getTimestamp(column);
        return t == null ? null : t.toInstant();
    }

    private static SqlParameterValue text(String s) {
        return new SqlParameterValue(Types.VARCHAR, s);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(String json) {
        return json == null ? new LinkedHashMap<>() : JSON.readValue(json, LinkedHashMap.class);
    }

    // ---- items by code

    List<Existing> existing(long projectId, ItemType type, Collection<String> codes) {
        if (codes.isEmpty()) return List.of();
        return jdbc.sql("""
                select id, code, biz_id from item
                where project_id = ? and item_type = ? and code = any(?) and parent_id is null and deleted_at is null""")
                .param(projectId).param(type.name()).param(codes.toArray(String[]::new))
                .query((rs, n) -> new Existing(rs.getLong(1), rs.getString(2), rs.getObject(3, Long.class))).list();
    }

    /** The types of the live items (children of live parents too) of each code. */
    Map<String, List<ItemType>> liveTypesByCode(long projectId, Collection<String> codes) {
        Map<String, List<ItemType>> out = new HashMap<>();
        if (codes.isEmpty()) return out;
        jdbc.sql("""
                select i.code, i.item_type from item i left join item p on p.id = i.parent_id
                where i.project_id = ? and i.code = any(?) and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)""")
                .param(projectId).param(codes.toArray(String[]::new))
                .query((rs, n) -> out.computeIfAbsent(rs.getString(1), k -> new ArrayList<>()).add(ItemType.valueOf(rs.getString(2)))).list();
        return out;
    }

    /** The id of a live item of the type and code: top-level first, else a child of a live parent when only one has it. */
    Map<String, Long> idsByTypeAndCode(long projectId, Collection<String> codes) {
        Map<String, Long> out = new HashMap<>();
        Map<String, Integer> count = new HashMap<>();
        if (codes.isEmpty()) return out;
        jdbc.sql("""
                select i.item_type, i.code, i.id, i.parent_id is null from item i left join item p on p.id = i.parent_id
                where i.project_id = ? and i.code = any(?) and i.deleted_at is null and (i.parent_id is null or p.deleted_at is null)
                order by (i.parent_id is null) desc, i.id""")
                .param(projectId).param(codes.toArray(String[]::new))
                .query((rs, n) -> {
                    String k = rs.getString(1) + "\u0000" + rs.getString(2);
                    if (rs.getBoolean(4) || count.merge(k, 1, Integer::sum) == 1) out.putIfAbsent(k, rs.getLong(3));
                    return null;
                }).list();
        return out;
    }

    /** The live children of the parents. */
    List<ChildRow> children(Collection<Long> parentIds) {
        if (parentIds.isEmpty()) return List.of();
        return jdbc.sql("select id, parent_id, code from item where parent_id = any(?) and deleted_at is null order by id")
                .param(parentIds.toArray(Long[]::new)).query((rs, n) -> new ChildRow(rs.getLong(1), rs.getLong(2), rs.getString(3))).list();
    }

    /** Row locks on the items, in id order, for the rest of the transaction: what a batch on them locks first too. */
    void lockItems(Collection<Long> ids) {
        if (ids.isEmpty()) return;
        jdbc.sql("select id from item where id = any(?) order by id for update").param(ids.toArray(Long[]::new)).query(Long.class).list();
    }

    // ---- runs

    long insertRun(long projectId, long userId, String fileName, String label, String state, Instant at, String problems, byte[] payload, int total) {
        return jdbc.sql("""
                insert into analysis_run (project_id, user_id, file_name, label, state, started_at, finished_at, problems, payload, total)
                values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?) returning id""")
                .param(projectId).param(userId).param(fileName).param(label).param(state).param(utc(at))
                .param(utc("INVALID".equals(state) ? at : null)).param(text(problems)).param(payload).param(total).query(Long.class).single();
    }

    private static final String RUN_COLS = """
            r.id, r.project_id, r.user_id, u.display_name, r.file_name, r.label, r.state, r.phase, r.total, r.done, r.started_at, r.finished_at,
            r.summary::text as summary, r.problems::text as problems, r.error""";

    private static Run run(ResultSet rs, int n) throws SQLException {
        return new Run(rs.getLong(1), rs.getLong(2), rs.getLong(3), rs.getString(4), rs.getString(5), rs.getString(6), rs.getString(7),
                rs.getString(8), rs.getInt(9), rs.getInt(10), instant(rs, "started_at"), instant(rs, "finished_at"), rs.getString("summary"),
                rs.getString("problems"), rs.getString("error"));
    }

    Optional<Run> run(long id) {
        return jdbc.sql("select " + RUN_COLS + " from analysis_run r join app_user u on u.id = r.user_id where r.id = ?").param(id)
                .query(AnalysisRepository::run).optional();
    }

    List<Run> runs(long projectId, int limit) {
        return jdbc.sql("select " + RUN_COLS + " from analysis_run r join app_user u on u.id = r.user_id where r.project_id = ? order by r.id desc limit ?")
                .param(projectId).param(limit).query(AnalysisRepository::run).list();
    }

    Optional<byte[]> payload(long id) {
        return jdbc.sql("select payload from analysis_run where id = ? and payload is not null").param(id).query(byte[].class).optional();
    }

    /** Claims a QUEUED or FAILED run for this process: false when another took it or it is done. */
    boolean start(long id) {
        return jdbc.sql("update analysis_run set state = 'RUNNING', error = null, finished_at = null where id = ? and state in ('QUEUED', 'FAILED')")
                .param(id).update() == 1;
    }

    void progress(long id, String phase, int done, int total, String summary) {
        jdbc.sql("update analysis_run set phase = ?, done = ?, total = ?, summary = ?::jsonb where id = ?")
                .param(phase).param(done).param(total).param(summary).param(id).update();
    }

    /** The batch's items came in by an import (V18): home, the bell's recipients and 사용 현황 tell them apart. */
    void recordBatch(java.util.UUID batchId, long projectId, long userId, Instant at) {
        jdbc.sql("insert into import_batch (batch_id, project_id, user_id, at) values (?, ?, ?, ?) on conflict do nothing")
                .param(batchId).param(projectId).param(userId).param(utc(at)).update();
    }

    void finish(long id, String summary, Instant at) {
        jdbc.sql("update analysis_run set state = 'DONE', phase = '', done = total, summary = ?::jsonb, finished_at = ?, payload = null where id = ?")
                .param(summary).param(utc(at)).param(id).update();
    }

    void fail(long id, String error, Instant at) {
        jdbc.sql("update analysis_run set state = 'FAILED', error = ?, finished_at = ? where id = ?").param(error).param(utc(at)).param(id).update();
    }

    /** Runs this server was writing when it stopped: they stopped part way, and go on when someone resumes them. */
    int failRunning(Instant at) {
        return jdbc.sql("update analysis_run set state = 'FAILED', error = '서버가 다시 시작되어 멈췄습니다. 이어서 하기를 누르세요.', finished_at = ? where state in ('RUNNING', 'QUEUED')")
                .param(utc(at)).update();
    }

    /** A run of the project still writing or stopped part way, other than {@code except}. */
    Optional<Run> unfinished(long projectId) {
        return jdbc.sql("select " + RUN_COLS + " from analysis_run r join app_user u on u.id = r.user_id "
                        + "where r.project_id = ? and r.state in ('QUEUED', 'RUNNING') order by r.id limit 1")
                .param(projectId).query(AnalysisRepository::run).optional();
    }

    // ---- provenance

    private static final String PROV_COLS = "item_id, project_id, item_type, run_id, reviewed_by, reviewed_at, seen::text, wrote::text, proposals::text, doc_seq, doc_hash, made";

    private static Prov prov(ResultSet rs, int n) throws SQLException {
        return new Prov(rs.getLong(1), rs.getLong(2), ItemType.valueOf(rs.getString(3)), rs.getLong(4), rs.getObject(5, Long.class),
                instant(rs, "reviewed_at"), map(rs.getString(7)), map(rs.getString(8)), map(rs.getString(9)), rs.getObject(10, Long.class),
                rs.getString(11), rs.getBoolean(12));
    }

    Map<Long, Prov> provs(Collection<Long> itemIds) {
        Map<Long, Prov> out = new HashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("select " + PROV_COLS + " from analysis_item where item_id = any(?)").param(itemIds.toArray(Long[]::new))
                .query(AnalysisRepository::prov).list().forEach(p -> out.put(p.itemId(), p));
        return out;
    }

    Optional<Prov> prov(long itemId) {
        return jdbc.sql("select " + PROV_COLS + " from analysis_item where item_id = ?").param(itemId).query(AnalysisRepository::prov).optional();
    }

    /** Locks the rows of those items, in id order. */
    Map<Long, Prov> lockProvs(Collection<Long> itemIds) {
        Map<Long, Prov> out = new HashMap<>();
        if (itemIds.isEmpty()) return out;
        jdbc.sql("select " + PROV_COLS + " from analysis_item where item_id = any(?) order by item_id for update").param(itemIds.toArray(Long[]::new))
                .query(AnalysisRepository::prov).list().forEach(p -> out.put(p.itemId(), p));
        return out;
    }

    void save(Prov p) {
        jdbc.sql("""
                insert into analysis_item (item_id, project_id, item_type, run_id, reviewed_by, reviewed_at, seen, wrote, proposals, doc_seq, doc_hash, made)
                values (?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?, ?, ?)
                on conflict (item_id) do update set run_id = excluded.run_id, reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at,
                  seen = excluded.seen, wrote = excluded.wrote, proposals = excluded.proposals, doc_seq = excluded.doc_seq, doc_hash = excluded.doc_hash,
                  made = analysis_item.made or excluded.made""")
                .param(p.itemId()).param(p.projectId()).param(p.type().name()).param(p.runId()).param(p.reviewedBy()).param(utc(p.reviewedAt()))
                .param(JSON.writeValueAsString(p.seen())).param(JSON.writeValueAsString(p.wrote())).param(JSON.writeValueAsString(p.proposals()))
                .param(p.docSeq()).param(text(p.docHash())).param(p.made()).update();
    }

    /**
     * Up to {@code limit} live top-level items of the 업무 and type an import made (V52) and did not find gone before, whose
     * codes are none of {@code codes}; of those 현행 시스템 only, unless {@code systems} is null.
     */
    List<Long> absent(long projectId, long bizId, ItemType type, Collection<Long> systems, Collection<String> codes, int limit) {
        String sql = """
                select a.item_id from analysis_item a join item i on i.id = a.item_id
                where a.project_id = ? and a.item_type = ? and a.made and a.seen -> 'absent' is null
                  and i.parent_id is null and i.deleted_at is null and i.biz_id = ? and i.code <> all(?)"""
                + (systems == null ? "" : " and i.system_id = any(?)") + " order by a.item_id limit ?";
        var q = jdbc.sql(sql).param(projectId).param(type.name()).param(bizId).param(codes.toArray(String[]::new));
        if (systems != null) q = q.param(systems.toArray(Long[]::new));
        return q.param(limit).query(Long.class).list();
    }

    /** The live items of the project among {@code ids} with a 삭제 제안. */
    List<Long> proposedDeletions(long projectId, Collection<Long> ids) {
        if (ids.isEmpty()) return List.of();
        return jdbc.sql("""
                select a.item_id from analysis_item a join item i on i.id = a.item_id
                where a.item_id = any(?) and a.project_id = ? and i.deleted_at is null and a.proposals -> 'delete' is not null order by a.item_id""")
                .param(ids.toArray(Long[]::new)).param(projectId).query(Long.class).list();
    }

    /** Live links touching the items or their live rows whose other end is live: what goes with them to 휴지통. */
    int linksOf(Collection<Long> itemIds) {
        if (itemIds.isEmpty()) return 0;
        return jdbc.sql("""
                with ends as (select id from item where id = any(?) and deleted_at is null
                              union select id from item where parent_id = any(?) and deleted_at is null)
                select count(*) from link l join item f on f.id = l.from_id join item t on t.id = l.to_id
                where (l.from_id in (select id from ends) or l.to_id in (select id from ends)) and f.deleted_at is null and t.deleted_at is null""")
                .param(itemIds.toArray(Long[]::new)).param(itemIds.toArray(Long[]::new)).query(Integer.class).single();
    }

    /** AI 작성 · 검토 전, as {@link AnalysisRunner#unreviewed} says it. */
    /** An item a 현행 분석 wrote and no one has confirmed, of the row named {@code a} ("a." or ""). */
    static String unreviewed(String a) {
        return "(" + a + "reviewed_at is null and (" + a + "wrote <> '{}'::jsonb or " + a + "doc_seq is not null))";
    }

    static final String UNREVIEWED = unreviewed("a.");

    /** The list's marks: its live items not reviewed yet ({@code unreviewed}), and those with proposals (by address). */
    record ListRow(long itemId, boolean unreviewed, Map<String, Object> proposals) {}

    List<ListRow> listRows(long projectId, ItemType type, Long parentId) {
        String sql = "select a.item_id, " + UNREVIEWED + ", case when a.proposals = '{}'::jsonb then null else a.proposals::text end"
                + " from analysis_item a join item i on i.id = a.item_id"
                + " where a.project_id = ? and a.item_type = ? and i.deleted_at is null"
                + " and (" + UNREVIEWED + " or a.proposals <> '{}'::jsonb)" + (parentId == null ? "" : " and i.parent_id = ?");
        var q = jdbc.sql(sql).param(projectId).param(type.name());
        if (parentId != null) q = q.param(parentId);
        return q.query((rs, n) -> new ListRow(rs.getLong(1), rs.getBoolean(2), rs.getString(3) == null ? Map.of() : map(rs.getString(3)))).list();
    }

    /** 검토율: per 업무, 현행 시스템 and type, the top-level items an import wrote, and how many of them are reviewed. */
    record ReviewCount(Long bizId, Long systemId, ItemType type, int items, int reviewed) {}

    List<ReviewCount> reviewCounts(long projectId) {
        return jdbc.sql("""
                select i.biz_id, i.system_id, a.item_type, count(*), count(a.reviewed_at)
                from analysis_item a join item i on i.id = a.item_id
                where a.project_id = ? and i.parent_id is null and i.deleted_at is null
                  and (a.reviewed_at is not null or a.wrote <> '{}'::jsonb or a.doc_seq is not null)
                group by i.biz_id, i.system_id, a.item_type""")
                .param(projectId).query((rs, n) -> new ReviewCount(rs.getObject(1, Long.class), rs.getObject(2, Long.class),
                        ItemType.valueOf(rs.getString(3)), rs.getInt(4), rs.getInt(5)))
                .list();
    }

    // ---- named versions

    long insertNamed(long itemId, String name, byte[] data, Long runId, long madeBy, Instant at) {
        return jdbc.sql("insert into doc_named_version (item_id, name, data, run_id, made_by, made_at) values (?, ?, ?, ?, ?, ?) returning id")
                .param(itemId).param(name).param(data).param(runId).param(madeBy).param(utc(at)).query(Long.class).single();
    }

    List<Named> named(long itemId) {
        return jdbc.sql("""
                select v.id, v.item_id, v.name, v.run_id, v.made_by, u.display_name, v.made_at, length(v.data)
                from doc_named_version v join app_user u on u.id = v.made_by where v.item_id = ? order by v.id desc""")
                .param(itemId).query((rs, n) -> new Named(rs.getLong(1), rs.getLong(2), rs.getString(3), rs.getObject(4, Long.class), rs.getLong(5),
                        rs.getString(6), instant(rs, "made_at"), rs.getInt(8))).list();
    }

    Optional<byte[]> namedData(long itemId, long id) {
        return jdbc.sql("select data from doc_named_version where item_id = ? and id = ?").param(itemId).param(id).query(byte[].class).optional();
    }

    String userName(long userId) {
        return jdbc.sql("select display_name from app_user where id = ?").param(userId).query(String.class).optional().orElse("");
    }

    // ---- items' current values, for the rerun rules

    /** Current values of the items at the addresses a run compares: name, system, fields.<key>. */
    Map<Long, Map<String, Object>> current(Collection<Long> ids) {
        Map<Long, Map<String, Object>> out = new HashMap<>();
        if (ids.isEmpty()) return out;
        jdbc.sql("select id, name, system_id, fields::text from item where id = any(?)").param(ids.toArray(Long[]::new)).query((rs, n) -> {
            Map<String, Object> v = new LinkedHashMap<>();
            String name = rs.getString(2);
            if (name != null && !name.isEmpty()) v.put("name", name);
            Long system = rs.getObject(3, Long.class);
            if (system != null) v.put("system", system);
            map(rs.getString(4)).forEach((k, x) -> v.put("fields." + k, x));
            out.put(rs.getLong(1), v);
            return null;
        }).list();
        return out;
    }
}
