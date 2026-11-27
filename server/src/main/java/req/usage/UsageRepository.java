package req.usage;

import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.auth.Role;
import req.matrix.LiveItems;
import req.meta.ItemType;
import req.template.TemplateService.Required;
import req.usage.UsageView.Accounts;
import req.usage.UsageView.BizDay;
import req.usage.UsageView.BizUsage;
import req.usage.UsageView.Created;
import req.usage.UsageView.DayCount;
import tools.jackson.databind.json.JsonMapper;

/** The usage page's reads, in one snapshot so the per-업무 counts agree with each other. */
@Repository
class UsageRepository {

    private static final String SEOUL_DAY = " at time zone 'Asia/Seoul')::date";

    private final JdbcClient jdbc;
    private final JsonMapper json;

    UsageRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    UsageView load(long projectId, LocalDate from, LocalDate to, List<Required> required) {
        OffsetDateTime start = from.atStartOfDay(ActiveDays.SEOUL).toOffsetDateTime();
        OffsetDateTime end = to.plusDays(1).atStartOfDay(ActiveDays.SEOUL).toOffsetDateTime();
        return new UsageView(from, to, accounts(), activeUsers(from, to), bizActive(projectId, from, to), created(projectId, start, end),
                comments(projectId, start, end), biz(projectId, required), null);
    }

    private List<Accounts> accounts() {
        return jdbc.sql("""
                select u.role, count(*), count(*) filter (where not exists (select 1 from user_day d where d.user_id = u.id))
                from app_user u where u.active group by u.role""")
                .query((rs, n) -> new Accounts(Role.valueOf(rs.getString(1)), rs.getLong(2), rs.getLong(3))).list();
    }

    private List<DayCount> activeUsers(LocalDate from, LocalDate to) {
        return jdbc.sql("select d.day, u.role, count(*) from user_day d join app_user u on u.id = d.user_id where d.day between ? and ? "
                + "group by d.day, u.role")
                .param(from).param(to)
                .query((rs, n) -> new DayCount(rs.getObject(1, LocalDate.class), Role.valueOf(rs.getString(2)), rs.getLong(3))).list();
    }

    /** Per day, the people of each of the project's 업무 who signed in, and those of none. */
    private List<BizDay> bizActive(long projectId, LocalDate from, LocalDate to) {
        List<BizDay> out = new ArrayList<>(jdbc.sql("""
                select d.day, ub.biz_id, count(*) from user_day d join user_biz ub on ub.user_id = d.user_id join biz b on b.id = ub.biz_id
                where b.project_id = ? and d.day between ? and ? group by 1, 2""")
                .param(projectId).param(from).param(to)
                .query((rs, n) -> new BizDay(rs.getObject(1, LocalDate.class), rs.getLong(2), rs.getLong(3))).list());
        out.addAll(jdbc.sql("""
                select d.day, count(*) from user_day d
                where d.day between ? and ? and not exists (select 1 from user_biz ub join biz b on b.id = ub.biz_id
                  where ub.user_id = d.user_id and b.project_id = ?)
                group by 1""")
                .param(from).param(to).param(projectId)
                .query((rs, n) -> new BizDay(rs.getObject(1, LocalDate.class), null, rs.getLong(2))).list());
        return out;
    }

    /** Each item's CREATE history row; an import's batch is in import_batch. */
    private List<Created> created(long projectId, OffsetDateTime start, OffsetDateTime end) {
        return jdbc.sql("select (h.changed_at" + SEOUL_DAY + ", u.role, i.item_type, count(*) filter (where b.batch_id is null), count(b.batch_id) "
                + "from item_history h join item i on i.id = h.item_id join app_user u on u.id = h.changed_by "
                + "left join import_batch b on b.batch_id = h.batch_id "
                + "where h.op = 'CREATE' and i.project_id = ? and h.changed_at >= ? and h.changed_at < ? group by 1, 2, 3")
                .param(projectId).param(start).param(end)
                .query((rs, n) -> new Created(rs.getObject(1, LocalDate.class), Role.valueOf(rs.getString(2)), ItemType.valueOf(rs.getString(3)),
                        rs.getLong(4), rs.getLong(5)))
                .list();
    }

    /** Every comment written, deleted ones too. */
    private List<DayCount> comments(long projectId, OffsetDateTime start, OffsetDateTime end) {
        return jdbc.sql("select (c.created_at" + SEOUL_DAY + ", u.role, count(*) from comment c join app_user u on u.id = c.author_id "
                + "where c.project_id = ? and c.created_at >= ? and c.created_at < ? group by 1, 2")
                .param(projectId).param(start).param(end)
                .query((rs, n) -> new DayCount(rs.getObject(1, LocalDate.class), Role.valueOf(rs.getString(2)), rs.getLong(3))).list();
    }

    private List<BizUsage> biz(long projectId, List<Required> required) {
        Map<Long, Long> items = counts(jdbc.sql("select i.biz_id, count(*) from " + LiveItems.FROM + " where " + LiveItems.WHERE
                + " group by i.biz_id").param(projectId));
        Map<Long, Long> undocumented = counts(jdbc.sql(LiveItems.undocumented("i.biz_id, count(*)") + " group by i.biz_id")
                .param(LiveItems.requiredKeys(json, required)).param(projectId));
        Map<Long, Instant> last = new HashMap<>();
        jdbc.sql("""
                select biz_id, max(at) from (
                  select i.biz_id, h.changed_at as at from item i join item_history h on h.item_id = i.id where i.project_id = ?
                  union all
                  select i.biz_id, c.created_at from comment c join comment_thread t on t.id = c.thread_id join item i on i.id = t.item_id
                  where c.project_id = ?
                ) a group by biz_id""")
                .param(projectId).param(projectId)
                .query(rs -> {
                    last.put(rs.getObject(1, Long.class), rs.getObject(2, OffsetDateTime.class).toInstant());
                });
        Map<Long, Long> assigned = counts(jdbc.sql("""
                select ub.biz_id, count(*) from user_biz ub join biz b on b.id = ub.biz_id join app_user u on u.id = ub.user_id
                where b.project_id = ? and u.active group by 1""").param(projectId));
        List<BizUsage> out = new ArrayList<>(jdbc.sql("select id, code, name from biz where project_id = ? order by sort_key").param(projectId)
                .query((rs, n) -> {
                    long id = rs.getLong(1);
                    return new BizUsage(id, rs.getString(2), rs.getString(3), items.getOrDefault(id, 0L), undocumented.getOrDefault(id, 0L),
                            last.get(id), assigned.getOrDefault(id, 0L));
                }).list());
        if (items.containsKey(null)) {
            out.add(new BizUsage(null, null, null, items.get(null), undocumented.getOrDefault(null, 0L), last.get(null), 0));
        }
        return out;
    }

    /** A (biz_id, count) statement as a map; the null key holds the items with no 업무. */
    private static Map<Long, Long> counts(JdbcClient.StatementSpec sql) {
        Map<Long, Long> m = new HashMap<>();
        sql.query(rs -> {
            m.put(rs.getObject(1, Long.class), rs.getLong(2));
        });
        return m;
    }
}
