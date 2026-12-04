package req.owner;

import java.util.HashSet;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.auth.Role;
import req.meta.ItemType;
import req.owner.OwnerPage.Spec;

/** The 업무 홈: what {@link BizHome} holds, read in one REPEATABLE READ transaction. Reading is open to everyone signed in. */
@Service
public class BizHomeService {

    private final JdbcClient jdbc;

    BizHomeService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    /** {@code bizIds}: the 업무 to cover, those under them included by the caller; empty for the whole project. */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public BizHome home(long projectId, List<Long> bizIds) {
        Long[] biz = bizIds.toArray(Long[]::new);
        List<BizHome.Person> people = biz.length == 0 ? List.of() : jdbc.sql("""
                select u.display_name, u.role from app_user u
                where u.active and u.role in ('BA', 'BUSINESS') and exists (select 1 from user_biz ub where ub.user_id = u.id and ub.biz_id = any(?))
                order by u.role, u.display_name""")
                .param(biz).query((rs, n) -> new BizHome.Person(rs.getString(1), Role.valueOf(rs.getString(2)))).list();
        List<Spec> specs = jdbc.sql(OwnerService.SPEC + """
                 where s.project_id = ? and s.item_type = 'BA_REQ' and s.deleted_at is null
                   and (cardinality(?::bigint[]) = 0 or s.biz_id = any(?::bigint[]))
                 order by s.code, s.id""")
                .param(projectId).param(biz).param(biz).query(OwnerService::spec).list();
        long added = specs.stream().filter(s -> SpecKind.NEW.equals(s.kind())).count();
        long changed = specs.stream().filter(s -> SpecKind.CHANGED.equals(s.kind())).count();

        Map<Long, BizHome.Goal> goals = new LinkedHashMap<>();
        Set<Long> held = new HashSet<>();
        jdbc.sql("""
                select s.id, s.status, g.id, g.code, g.name from item s
                join lateral (
                  select l.from_id as goal from link l where l.link_type = 'GOAL_BA' and l.to_id = s.id
                  union
                  select gl.from_id from link f join item r on r.id = f.from_id and r.deleted_at is null
                    join link gl on gl.to_id = r.id and gl.link_type = 'GOAL_REQ'
                  where f.link_type = 'REFINES' and f.to_id = s.id) x on true
                join item g on g.id = x.goal and g.deleted_at is null
                where s.id = any(?)""")
                .param(specs.stream().map(Spec::id).toArray(Long[]::new)).query(rs -> {
                    held.add(rs.getLong(1));
                    boolean confirmed = "확인완료".equals(rs.getString(2));
                    goals.merge(rs.getLong(3), new BizHome.Goal(rs.getLong(3), rs.getString(4), rs.getString(5), 1, confirmed ? 1 : 0),
                            (a, b) -> new BizHome.Goal(a.id(), a.code(), a.name(), a.specs() + 1, a.confirmed() + b.confirmed()));
                });
        List<Spec> loose = specs.stream().filter(s -> !SpecKind.CURRENT.equals(s.kind()) && !held.contains(s.id())).toList();

        List<BizHome.Place> places = jdbc.sql("""
                select t.id, t.item_type, t.code, t.name, t.origin,
                  (select count(*) from item s where s.owner_item_id = t.id and s.item_type = 'BA_REQ' and s.deleted_at is null) as specs,
                  exists (select 1 from link l join item q on q.id = l.from_id and q.deleted_at is null
                          where l.link_type = 'REQ_ITEM' and l.to_id = t.id)
                  or exists (select 1 from item s where s.owner_item_id = t.id and s.item_type = 'BA_REQ' and s.deleted_at is null
                          and (s.origin = 'NEW' or exists (select 1 from link l join item q on q.id = l.from_id
                               where l.link_type in ('REFINES', 'GOAL_BA') and l.to_id = s.id and q.deleted_at is null))) as asked
                from item t
                where t.project_id = ? and t.item_type in ('SCREEN', 'RULE') and t.deleted_at is null
                  and (cardinality(?::bigint[]) = 0 or t.biz_id = any(?::bigint[]))
                order by t.item_type, t.code, t.id""")
                .param(projectId).param(biz).param(biz)
                .query((rs, n) -> new BizHome.Place(rs.getLong(1), ItemType.valueOf(rs.getString(2)), rs.getString(3), rs.getString(4),
                        "NEW".equals(rs.getString(5)) ? SpecKind.NEW : rs.getBoolean(7) ? SpecKind.CHANGED : SpecKind.CURRENT, rs.getLong(6)))
                .list();
        return new BizHome(people, new BizHome.Kinds(specs.size() - added - changed, changed, added),
                goals.values().stream().sorted(Comparator.comparingLong(BizHome.Goal::specs).reversed()).toList(), loose, places);
    }
}
