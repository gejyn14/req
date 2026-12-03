package req.home;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.comment.Mentions;
import req.flow.Action;
import req.home.Home.Group;
import req.home.Home.Mark;
import req.home.Home.Row;
import req.inbox.Todo.Person;
import req.item.ItemLabel;
import req.matrix.LiveItems;
import req.meta.BaReqStatus;
import req.meta.BizReqStatus;
import req.meta.ItemType;
import req.template.TemplateService.Required;
import tools.jackson.databind.json.JsonMapper;

/**
 * SQL of the home's sections. A section of rows reads its count and its first {@code limit} rows in one statement, whose
 * columns are an item's label and status, then {@code by_id}, {@code by_name}, {@code at}, {@code note}, {@code mark} and
 * {@code total} ({@link #rows}).
 */
@Repository
class HomeRepository {

    /** A section's count and its first rows. */
    record Rows(int count, List<Row> rows) {}

    private static final String REJECTED_PREFIX = Action.REJECT.comment("");
    private static final String REVISION_PREFIX = Action.ASK_REVISION.comment("");

    private final JdbcClient jdbc;
    private final JsonMapper json;

    HomeRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    /** The 의견 no admin has marked done yet, in every project (the admin page lists them all). */
    int newFeedback() {
        return jdbc.sql("select count(*)::int from feedback where status = 'NEW'").query(Integer.class).single();
    }

    /** The user's live 현업 요구사항 at 반려, the newest first, each with the reason and who gave it. */
    Rows rejected(long userId, long projectId, int limit) {
        return rows(jdbc.sql("""
                with mine as (
                  select i.id, i.item_type, i.code, i.name, i.status, i.updated_at, count(*) over () as total from item i
                  where i.project_id = ? and i.item_type = 'BIZ_REQ' and i.created_by = ? and i.deleted_at is null and i.status = ?
                  order by i.updated_at desc, i.id desc limit ?)
                select m.*, c.author_id as by_id, u.display_name as by_name, c.created_at as at, c.body as note, null as mark from mine m
                  left join lateral (select c.author_id, c.created_at, c.body from comment_thread t join comment c on c.thread_id = t.id
                    where t.item_id = m.id and c.deleted_at is null and starts_with(c.body, ?) order by c.id desc limit 1) c on true
                  left join app_user u on u.id = c.author_id
                order by m.updated_at desc, m.id desc""")
                .param(projectId).param(userId).param(BizReqStatus.REJECTED.label()).param(limit).param(REJECTED_PREFIX), REJECTED_PREFIX);
    }

    /** The user's live 현업 요구사항 by status. */
    List<Group> myRequirements(long userId, long projectId) {
        return jdbc.sql("""
                select i.item_type, i.status, count(*)::int from item i
                where i.project_id = ? and i.item_type = 'BIZ_REQ' and i.created_by = ? and i.deleted_at is null group by 1, 2""")
                .param(projectId).param(userId).query(HomeRepository::group).list();
    }

    /** The user's live 현업 요구사항, each with its status. */
    List<Row> mine(long userId, long projectId) {
        return jdbc.sql("""
                select i.id, i.item_type, i.code, i.name, i.status from item i
                where i.project_id = ? and i.item_type = 'BIZ_REQ' and i.created_by = ? and i.deleted_at is null""")
                .param(projectId).param(userId).query((rs, n) -> Row.of(label(rs), rs.getString("status"), null, null, null, null)).list();
    }

    /** 제출 현업 요구사항 of these 업무 (null: every 업무), the newest first, each with its author. */
    Rows submitted(Collection<Long> bizIds, long projectId, int limit) {
        var q = jdbc.sql("""
                select i.id, i.item_type, i.code, i.name, i.status, i.created_by as by_id, u.display_name as by_name, i.updated_at as at,
                  null as note, null as mark, count(*) over () as total
                from item i join app_user u on u.id = i.created_by
                where i.project_id = ? and i.item_type = 'BIZ_REQ' and i.deleted_at is null and i.status = ? %s
                order by i.updated_at desc, i.id desc limit ?""".formatted(bizIds == null ? "" : "and i.biz_id = any(?)"))
                .param(projectId).param(BizReqStatus.SUBMITTED.label());
        if (bizIds != null) q = q.param(bizIds.toArray(Long[]::new));
        return rows(q.param(limit), null);
    }

    /**
     * Live BA 요구사항 whose last round ended 보완요청 and that have not been asked again, which the user rewrites: they own
     * it, or nobody does and they asked that round. The newest answer first, with who asked for 보완 and what.
     */
    Rows revisions(long userId, long projectId, int limit) {
        return rows(jdbc.sql("""
                with mine as (
                  select i.id, i.item_type, i.code, i.name, i.status, r.id as round_id, r.closed_at, count(*) over () as total
                  from item i join confirm_round r on r.item_id = i.id
                  where i.project_id = ? and i.item_type = 'BA_REQ' and i.deleted_at is null and i.status = ? and r.outcome = 'REVISION'
                    and r.seq = (select max(x.seq) from confirm_round x where x.item_id = i.id)
                    and (? = any(i.owner_ids) or (cardinality(i.owner_ids) = 0 and r.requested_by = ?))
                  order by r.closed_at desc, i.id desc limit ?)
                select m.*, a.user_id as by_id, u.display_name as by_name, m.closed_at as at, c.body as note, null as mark from mine m
                  left join lateral (select cr.user_id, cr.comment_id from confirm_recipient cr where cr.round_id = m.round_id
                    and cr.answer = 'REVISION' order by cr.answered_at desc limit 1) a on true
                  left join app_user u on u.id = a.user_id
                  left join comment c on c.id = a.comment_id and c.deleted_at is null
                order by m.closed_at desc, m.id desc""")
                .param(projectId).param(BaReqStatus.REVISION.label()).param(userId).param(userId).param(limit), REVISION_PREFIX);
    }

    /** The user's open 확인요청 on live BA 요구사항, the newest first, each with the active recipients yet to answer. */
    Rows openRequests(long userId, long projectId, int limit) {
        return rows(jdbc.sql("""
                with mine as (
                  select r.id as round_id, r.requested_at as at, i.id, i.item_type, i.code, i.name, i.status, count(*) over () as total
                  from confirm_round r join item i on i.id = r.item_id
                  where r.project_id = ? and r.requested_by = ? and r.outcome is null and i.deleted_at is null
                  order by r.requested_at desc, r.id desc limit ?)
                select m.*, null::bigint as by_id, null as by_name, null as mark,
                  (select '확인 대기: ' || string_agg(u.display_name, ', ' order by u.display_name, u.id) from confirm_recipient c
                     join app_user u on u.id = c.user_id where c.round_id = m.round_id and c.answer is null and u.active) as note
                from mine m order by m.at desc, m.round_id desc""")
                .param(projectId).param(userId).param(limit), null);
    }

    /**
     * The live items the user owns: the ones someone else assigned to them first, the newest assignment first, then the
     * rest by their last change. An assignment is the item's last history row that set its owner (its create, or an owner
     * edit), by someone else and not by an import. It is NEW while the user's ASSIGNED note from that person, which counts
     * every assignment since it started, is unread.
     */
    Rows owned(long userId, long projectId, int limit) {
        return rows(jdbc.sql("""
                with mine as (
                  select i.id, i.item_type, i.code, i.name, i.status, i.updated_at from %s where ? = any(i.owner_ids) and %s),
                assigned as (
                  select m.id, h.changed_by as by_id, h.changed_at as at from mine m
                    cross join lateral (select h.changed_by, h.changed_at, h.batch_id from item_history h
                      where h.item_id = m.id and (h.op = 'CREATE' or h.op = 'UPDATE' and h.field = 'owner') order by h.id desc limit 1) h
                  where h.changed_by <> ? and not exists (select 1 from import_batch b where b.batch_id = h.batch_id))
                select m.id, m.item_type, m.code, m.name, m.status, a.by_id, u.display_name as by_name, a.at, null as note,
                  case when exists (select 1 from notification n where n.user_id = ? and n.project_id = ? and n.kind = 'ASSIGNED'
                    and n.read_at is null and n.actor_id = a.by_id and n.created_at <= a.at) then 'NEW' end as mark,
                  count(*) over () as total
                from mine m left join assigned a on a.id = m.id left join app_user u on u.id = a.by_id
                order by a.at desc nulls last, m.updated_at desc, m.id desc limit ?""".formatted(LiveItems.FROM, LiveItems.WHERE))
                .param(userId).param(projectId).param(userId).param(userId).param(projectId).param(limit), null);
    }

    /** The live items the user owns, by type. */
    List<Group> ownedTypes(long userId, long projectId) {
        return jdbc.sql("select i.item_type, null as status, count(*)::int from %s where ? = any(i.owner_ids) and %s group by 1"
                        .formatted(LiveItems.FROM, LiveItems.WHERE))
                .param(userId).param(projectId).query(HomeRepository::group).list();
    }

    /**
     * 답할 댓글: the open threads on live items the user owns or wrote, whose last comment is someone else's, and the open
     * threads whose comment @-names the user with no comment of theirs after it, the newest last comment first. Not a
     * parent's: a thread on a column is its own writer's. The author is counted as req.inbox.Recipients counts one: not
     * for an imported item. An @ in an item's text or document, or in a thread on a 문서's words, reaches the user
     * through the bell: a 문서 under review holds hundreds of them.
     */
    Rows toAnswer(long userId, long projectId, int limit) {
        int[] total = {0};
        List<Row> rows = new ArrayList<>();
        jdbc.sql("""
                with open as (
                  select t.id, t.item_id, t.anchor is not null as document from comment_thread t
                    join item i on i.id = t.item_id
                  where t.project_id = :p and t.resolved_at is null and i.deleted_at is null
                    and (:u = any(i.owner_ids) or i.created_by = :u and not %s)
                  union
                  select t.id, t.item_id, t.anchor is not null from comment m
                    join comment_thread t on t.id = m.thread_id
                    join item i on i.id = t.item_id
                  where m.mentions @> array[:u]::bigint[] and m.deleted_at is null
                    and t.project_id = :p and t.resolved_at is null and t.anchor is null and i.deleted_at is null
                    and not exists (select 1 from comment r where r.thread_id = m.thread_id and r.author_id = :u and r.id > m.id
                                      and r.deleted_at is null)),
                waiting as (
                  select o.*, c.author_id, c.body, c.created_at, count(*) over () as total from open o
                    cross join lateral (select c.author_id, c.body, c.created_at from comment c where c.thread_id = o.id and c.deleted_at is null
                      order by c.id desc limit 1) c
                  where c.author_id <> :u
                  order by c.created_at desc, o.id desc limit :limit)
                select i.id, i.item_type, i.code, i.name, i.status, w.id as thread, w.document, w.author_id as by_id, u.display_name as by_name,
                  w.created_at as at, w.body as note, w.total
                from waiting w join item i on i.id = w.item_id join app_user u on u.id = w.author_id
                order by w.created_at desc, w.id desc""".formatted(imported("i")))
                .param("p", projectId).param("u", userId).param("limit", limit)
                .query(rs -> {
                    total[0] = rs.getInt("total");
                    rows.add(new Row(label(rs), rs.getString("status"), new Person(rs.getLong("by_id"), rs.getString("by_name")),
                            rs.getObject("at", OffsetDateTime.class).toInstant(), Mentions.firstLine(rs.getString("note")), null,
                            rs.getLong("thread"), rs.getBoolean("document"), null));
                });
        return new Rows(total[0], rows);
    }

    /** Whether the item's CREATE row came from an import batch (V18's import_batch). */
    private static String imported(String alias) {
        return """
                exists (select 1 from item_history h join import_batch b on b.batch_id = h.batch_id
                  where h.item_id = %1$s.id and h.op = 'CREATE')""".formatted(alias);
    }

    /** The user's live items with a required field empty, by type. */
    List<Group> undocumentedTypes(long userId, long projectId, List<Required> required) {
        return jdbc.sql(LiveItems.undocumented("i.item_type, null as status, count(*)::int") + " and ? = any(i.owner_ids) group by 1")
                .param(LiveItems.requiredKeys(json, required)).param(projectId).param(userId).query(HomeRepository::group).list();
    }

    /** The first of those items by type and code. */
    List<Row> undocumented(long userId, long projectId, List<Required> required, int limit) {
        return jdbc.sql(LiveItems.undocumented("i.id, i.item_type, i.code, i.name, i.status") + " and ? = any(i.owner_ids) order by i.item_type, i.code, i.id limit ?")
                .param(LiveItems.requiredKeys(json, required)).param(projectId).param(userId).param(limit)
                .query((rs, n) -> Row.of(label(rs), rs.getString("status"), null, null, null, null)).list();
    }

    /** The project's live 요구사항 by type and status; of these 업무 only, unless null. */
    List<Group> requirementTotals(long projectId, Collection<Long> bizIds) {
        var q = jdbc.sql("""
                select i.item_type, i.status, count(*)::int from item i
                where i.project_id = ? and i.item_type in ('GOAL', 'BIZ_REQ', 'BA_REQ', 'IT_REQ') and i.deleted_at is null %s
                group by 1, 2""".formatted(bizIds == null ? "" : "and i.biz_id = any(?)")).param(projectId);
        if (bizIds != null) q = q.param(bizIds.toArray(Long[]::new));
        return q.query(HomeRepository::group).list();
    }

    /** A note that starts with {@code prefix} (the comment a flow action wrote) loses it. */
    private static Rows rows(JdbcClient.StatementSpec q, String prefix) {
        int[] total = {0};
        List<Row> rows = new ArrayList<>();
        q.query(rs -> {
            total[0] = rs.getInt("total");
            long by = rs.getLong("by_id");
            Person person = rs.wasNull() ? null : new Person(by, rs.getString("by_name"));
            OffsetDateTime at = rs.getObject("at", OffsetDateTime.class);
            String note = rs.getString("note");
            if (note != null && prefix != null && note.startsWith(prefix)) note = note.substring(prefix.length());
            String mark = rs.getString("mark");
            rows.add(Row.of(label(rs), rs.getString("status"), person, at == null ? null : at.toInstant(), note,
                    mark == null ? null : Mark.valueOf(mark)));
        });
        return new Rows(total[0], rows);
    }

    private static ItemLabel label(ResultSet rs) throws SQLException {
        return new ItemLabel(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"), rs.getString("name"));
    }

    private static Group group(ResultSet rs, int n) throws SQLException {
        return new Group(ItemType.valueOf(rs.getString(1)), rs.getString(2), rs.getInt(3));
    }
}
