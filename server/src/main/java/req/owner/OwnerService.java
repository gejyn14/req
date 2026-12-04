package req.owner;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.item.Alias;
import req.meta.ItemType;
import req.owner.OwnerPage.Owner;
import req.owner.OwnerPage.Part;
import req.owner.OwnerPage.Request;
import req.owner.OwnerPage.Spec;

/**
 * The reads of 소속: an owner's page, a requirement's own 소속, and the 명세 a 요청 was split into. Reading is open to
 * everyone signed in, as every item read is; only live items show. Each read is one REPEATABLE READ transaction, so its
 * parts agree.
 */
@Service
public class OwnerService {

    /** A 명세 or IT 요건 row with its own 소속, and whether a live 요청 refines it or a live RFP 요구사항 holds it. */
    private static final String SPEC = """
            select s.id, s.item_type, s.code, s.name, s.status, s.owner_part_id, s.owner_item_id, s.owner_seq, s.origin, s.biz_id,
              o.item_type as owner_type, o.code as owner_code, o.name as owner_name,
              exists (select 1 from link l join item q on q.id = l.from_id
                      where l.link_type in ('REFINES', 'GOAL_BA') and l.to_id = s.id and q.deleted_at is null) as refined
            from item s left join item o on o.id = s.owner_item_id and o.deleted_at is null
            """;

    /** The 소속 of one requirement, for its detail: the owner, the alias and 구분, and the components a 화면 offers. */
    public record Belong(Ref owner, Ref part, String alias, String kind, List<Ref> parts) {}

    public record Ref(long id, ItemType type, String code, String name) {}

    /** The 명세 refined from one 요청 (REFINES), each with its own 소속; the web groups them by it. */
    public record Split(List<Spec> specs) {}

    /**
     * A 명세 or 요청 written under a 화면 or 업무 규칙, for that owner's list: {@code ownerItemId} is the owner, {@code assignee}
     * the 담당자's name.
     */
    public record Under(long id, ItemType type, String code, String alias, String name, String status, long ownerItemId, String assignee) {}

    public record Owned(List<Under> rows) {}

    private final JdbcClient jdbc;

    public OwnerService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** 404 unless {@code ownerId} is a live 화면 or 업무 규칙 of the project. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public OwnerPage page(long projectId, long ownerId) {
        Owner owner = jdbc.sql("""
                select i.id, i.item_type, i.code, i.name, i.biz_id, i.owner_id, u.display_name, i.status from item i
                left join app_user u on u.id = i.owner_id
                where i.id = ? and i.project_id = ? and i.deleted_at is null and i.item_type in ('SCREEN', 'RULE')""")
                .param(ownerId).param(projectId)
                .query((rs, n) -> new Owner(rs.getLong(1), ItemType.valueOf(rs.getString(2)), rs.getString(3), rs.getString(4),
                        rs.getObject(5, Long.class), rs.getObject(6, Long.class), rs.getString(7), rs.getString(8)))
                .optional().orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "화면이나 업무 규칙을 찾을 수 없습니다."));
        List<Part> parts = jdbc.sql("""
                select c.id, c.code, c.name, (select count(*) from item s where s.owner_part_id = c.id and s.owner_item_id = c.parent_id
                  and s.item_type = 'BA_REQ' and s.deleted_at is null)
                from item c where c.parent_id = ? and c.item_type = 'SCREEN_IO' and c.deleted_at is null order by c.sort_key, c.id""")
                .param(ownerId).query((rs, n) -> new Part(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getLong(4))).list();
        List<Spec> specs = jdbc.sql(SPEC + " where s.owner_item_id = ? and s.item_type = 'BA_REQ' and s.deleted_at is null order by s.owner_seq, s.id")
                .param(ownerId).query(OwnerService::spec).list();
        List<Spec> others = jdbc.sql(SPEC + """
                 where s.item_type in ('BA_REQ', 'IT_REQ') and s.deleted_at is null and s.owner_item_id is distinct from ?
                   and s.id in (select l.from_id from link l where l.link_type = 'REQ_ITEM' and (l.to_id = ?
                     or l.to_id in (select c.id from item c where c.parent_id = ? and c.deleted_at is null)))
                 order by s.item_type, s.code""")
                .param(ownerId).param(ownerId).param(ownerId).query(OwnerService::spec).list();
        List<Request> requests = jdbc.sql("""
                select id, code, name, status, owner_part_id from item
                where owner_item_id = ? and item_type = 'BIZ_REQ' and deleted_at is null order by id""")
                .param(ownerId)
                .query((rs, n) -> new Request(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getString(4), rs.getObject(5, Long.class)))
                .list();
        List<OwnerPage.Use> uses = owner.type() != ItemType.SCREEN ? List.of() : jdbc.sql("""
                select l.id, t.id, t.item_type, t.code, t.name, t.status from link l join item t on t.id = l.to_id and t.deleted_at is null
                where l.from_id = ? and l.link_type = 'USES' and t.item_type in ('PROCESS', 'PROGRAM')
                order by case when t.item_type = 'PROCESS' then 0 else 1 end, t.code""")
                .param(ownerId)
                .query((rs, n) -> new OwnerPage.Use(rs.getLong(1), rs.getLong(2), ItemType.valueOf(rs.getString(3)), rs.getString(4),
                        rs.getString(5), rs.getString(6)))
                .list();
        return new OwnerPage(owner, parts, specs, others, requests, uses);
    }

    /** The project's live RFP 요구사항 in list order, each with its counts. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<GoalPage.Card> goals(long projectId) {
        return jdbc.sql("""
                select g.id, g.code, g.name, g.status,
                  array(select x.display_name from unnest(g.owner_ids) with ordinality o(id, n) join app_user x on x.id = o.id order by o.n),
                  c.specs, c.confirmed,
                  (select count(*) from link l join item r on r.id = l.to_id and r.deleted_at is null
                   where l.link_type = 'GOAL_REQ' and l.from_id = g.id),
                  (select count(*) from link l join item r on r.id = l.to_id and r.deleted_at is null
                   where l.link_type = 'GOAL_IT' and l.from_id = g.id),
                  (select count(*) from deck d where d.goal_id = g.id and d.deleted_at is null)
                from item g
                cross join lateral (
                  select count(*) as specs, count(*) filter (where s.status = '확인완료') as confirmed from item s
                  where s.item_type = 'BA_REQ' and s.deleted_at is null and s.id in (
                    select l.to_id from link l where l.link_type = 'GOAL_BA' and l.from_id = g.id
                    union
                    select f.to_id from link l join item r on r.id = l.to_id and r.deleted_at is null
                      join link f on f.from_id = r.id and f.link_type = 'REFINES'
                    where l.link_type = 'GOAL_REQ' and l.from_id = g.id)) c
                where g.project_id = ? and g.item_type = 'GOAL' and g.deleted_at is null
                order by g.sort_key, g.id""")
                .param(projectId)
                .query((rs, n) -> new GoalPage.Card(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getString(4),
                        List.of((String[]) rs.getArray(5).getArray()), rs.getLong(6), rs.getLong(7), rs.getLong(8), rs.getLong(9), rs.getLong(10)))
                .list();
    }

    /** 404 unless {@code goalId} is a live RFP 요구사항 of the project. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public GoalPage goal(UserPrincipal u, long projectId, long goalId) {
        GoalPage.Goal goal = jdbc.sql("""
                select g.id, g.code, g.name, g.status,
                  array(select x.display_name from unnest(g.owner_ids) with ordinality o(id, n) join app_user x on x.id = o.id order by o.n)
                from item g where g.id = ? and g.project_id = ? and g.item_type = 'GOAL' and g.deleted_at is null""")
                .param(goalId).param(projectId)
                .query((rs, n) -> new GoalPage.Goal(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getString(4),
                        List.of((String[]) rs.getArray(5).getArray())))
                .optional().orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "RFP 요구사항을 찾을 수 없습니다."));
        List<Spec> specs = jdbc.sql(SPEC + """
                 where s.item_type = 'BA_REQ' and s.deleted_at is null and s.id in (
                   select l.to_id from link l where l.link_type = 'GOAL_BA' and l.from_id = ?
                   union
                   select f.to_id from link l join item r on r.id = l.to_id and r.deleted_at is null
                     join link f on f.from_id = r.id and f.link_type = 'REFINES'
                   where l.link_type = 'GOAL_REQ' and l.from_id = ?)
                 order by s.code, s.id""")
                .param(goalId).param(goalId).query(OwnerService::spec).list();
        Long[] ids = specs.stream().map(Spec::id).toArray(Long[]::new);
        Map<Long, List<GoalPage.Ref>> grounds = new LinkedHashMap<>();
        jdbc.sql("""
                select l.to_id, r.id, r.code from link l join item r on r.id = l.from_id and r.deleted_at is null
                where l.link_type = 'REFINES' and l.to_id = any(?) order by r.code, r.id""")
                .param(ids).query(rs -> {
                    grounds.computeIfAbsent(rs.getLong(1), k -> new ArrayList<>()).add(new GoalPage.Ref(rs.getLong(2), rs.getString(3)));
                });
        List<GoalPage.Rule> rules = jdbc.sql("""
                select t.id, t.code, t.name, t.origin from item t
                where t.item_type = 'RULE' and t.deleted_at is null
                  and (t.id in (select s.owner_item_id from item s where s.id = any(?))
                    or t.id in (select l.to_id from link l where l.link_type = 'REQ_ITEM' and l.from_id = any(?)))
                order by t.code, t.id""")
                .param(ids).param(ids)
                .query((rs, n) -> new GoalPage.Rule(rs.getLong(1), rs.getString(2), rs.getString(3),
                        "NEW".equals(rs.getString(4)) ? SpecKind.NEW : SpecKind.CHANGED))
                .list();
        List<GoalPage.Count> impact = jdbc.sql("""
                select t.item_type, count(distinct t.id) from link l join item t on t.id = l.to_id and t.deleted_at is null
                where l.link_type = 'REQ_ITEM' and l.from_id = any(?) group by t.item_type""")
                .param(ids).query((rs, n) -> new GoalPage.Count(ItemType.valueOf(rs.getString(1)), rs.getLong(2))).list().stream()
                .filter(c -> c.type().kind() != ItemType.Kind.CHILD).sorted(Comparator.comparing(GoalPage.Count::type)).toList();
        long toConfirm = jdbc.sql("""
                select count(*) from item s join item g on g.id = ?
                where s.id = any(?) and s.status = '확인요청' and (
                  exists (select 1 from link l join item b on b.id = l.from_id
                          where l.link_type = 'REFINES' and l.to_id = s.id and b.deleted_at is null and b.created_by = ?)
                  or ? and ? = any(g.owner_ids) and not exists (select 1 from link l join item b on b.id = l.from_id
                          where l.link_type = 'REFINES' and l.to_id = s.id and b.deleted_at is null))""")
                .param(goalId).param(ids).param(u.id()).param(u.role() == Role.BUSINESS).param(u.id()).query(Long.class).single();
        long openThreads = jdbc.sql("""
                select count(*) from comment_thread t where t.item_id = any(?) and t.resolved_at is null
                  and exists (select 1 from comment c where c.thread_id = t.id and c.deleted_at is null)""")
                .param(ids).query(Long.class).single();
        long toRevise = specs.stream().filter(s -> "보완요청".equals(s.status())).count();
        return new GoalPage(goal, specs, grounds, rows("GOAL_REQ", goalId), rows("GOAL_IT", goalId), rules, impact,
                new GoalPage.Todo(toConfirm, toRevise, openThreads));
    }

    private List<GoalPage.Row> rows(String linkType, long goalId) {
        return jdbc.sql("""
                select r.id, r.code, r.name, r.status, r.biz_id from link l join item r on r.id = l.to_id and r.deleted_at is null
                where l.link_type = ? and l.from_id = ? order by r.code, r.id""")
                .param(linkType).param(goalId)
                .query((rs, n) -> new GoalPage.Row(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getString(4), rs.getObject(5, Long.class)))
                .list();
    }

    /** 404 when the item is missing, deleted or of another project. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Belong belong(long projectId, long itemId) {
        Spec s = jdbc.sql(SPEC + " where s.id = ? and s.project_id = ? and s.deleted_at is null").param(itemId).param(projectId)
                .query(OwnerService::spec).optional()
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다."));
        Ref owner = s.ownerCode() == null ? null : new Ref(s.ownerItemId(), s.ownerType(), s.ownerCode(), s.ownerName());
        List<Ref> parts = owner == null || owner.type() != ItemType.SCREEN ? List.of() : jdbc.sql("""
                select id, code, name from item where parent_id = ? and item_type = 'SCREEN_IO' and deleted_at is null order by sort_key, id""")
                .param(owner.id()).query((rs, n) -> new Ref(rs.getLong(1), ItemType.SCREEN_IO, rs.getString(2), rs.getString(3))).list();
        Ref part = s.partId() == null ? null : parts.stream().filter(p -> p.id() == s.partId()).findFirst().orElse(null);
        return new Belong(owner, part, s.alias(), s.kind(), parts);
    }

    /** 404 unless the item is a live 현업 요구사항 of the project. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Split split(long projectId, long requestId) {
        boolean found = jdbc.sql("select count(*) from item where id = ? and project_id = ? and item_type = 'BIZ_REQ' and deleted_at is null")
                .param(requestId).param(projectId).query(Long.class).single() > 0;
        if (!found) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "요청을 찾을 수 없습니다.");
        return new Split(jdbc.sql(SPEC + """
                 where s.item_type = 'BA_REQ' and s.deleted_at is null
                   and s.id in (select l.to_id from link l where l.link_type = 'REFINES' and l.from_id = ?)
                 order by o.code nulls last, s.owner_seq, s.code""")
                .param(requestId).query(OwnerService::spec).list());
    }

    /**
     * The live 명세 and 요청 written under every live item of {@code ownerType} (SCREEN or RULE) of the project: by owner,
     * 명세 first by number, then 요청. A list of 화면 or 업무 규칙 shows them under each row.
     */
    @Transactional(readOnly = true)
    public Owned owned(long projectId, ItemType ownerType) {
        if (ownerType != ItemType.SCREEN && ownerType != ItemType.RULE) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_TYPE", "화면이나 업무 규칙만 고를 수 있습니다.");
        }
        return new Owned(jdbc.sql("""
                select s.id, s.item_type, s.code, s.owner_seq, o.code as owner_code, s.name, s.status, s.owner_item_id, u.display_name
                from item s join item o on o.id = s.owner_item_id and o.deleted_at is null and o.item_type = ?
                left join app_user u on u.id = s.owner_id
                where s.project_id = ? and s.item_type in ('BA_REQ', 'BIZ_REQ') and s.deleted_at is null
                order by s.owner_item_id, case when s.item_type = 'BA_REQ' then 0 else 1 end, s.owner_seq nulls last, s.id""")
                .param(ownerType.name()).param(projectId)
                .query((rs, n) -> {
                    Integer seq = rs.getObject("owner_seq", Integer.class);
                    return new Under(rs.getLong("id"), ItemType.valueOf(rs.getString("item_type")), rs.getString("code"),
                            seq == null ? null : Alias.of(rs.getString("owner_code"), seq), rs.getString("name"), rs.getString("status"),
                            rs.getLong("owner_item_id"), rs.getString("display_name"));
                }).list());
    }

    private static Spec spec(ResultSet rs, int n) throws SQLException {
        ItemType type = ItemType.valueOf(rs.getString("item_type"));
        String ownerCode = rs.getString("owner_code");
        Integer seq = rs.getObject("owner_seq", Integer.class);
        String ownerType = rs.getString("owner_type");
        return new Spec(rs.getLong("id"), type, rs.getString("code"), seq == null || ownerCode == null ? null : Alias.of(ownerCode, seq),
                rs.getString("name"), rs.getString("status"), rs.getObject("owner_part_id", Long.class),
                ownerCode == null ? null : rs.getObject("owner_item_id", Long.class), ownerType == null ? null : ItemType.valueOf(ownerType),
                ownerCode, rs.getString("owner_name"), rs.getString("origin"),
                type == ItemType.BA_REQ ? SpecKind.of(rs.getString("origin"), rs.getBoolean("refined")) : null, rs.getObject("biz_id", Long.class));
    }
}
