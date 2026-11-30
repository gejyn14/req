package req.project;

import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

/** SQL for project, biz, current_system and user_biz. */
@Repository
public class ProjectRepository {

    private final JdbcClient jdbc;

    public ProjectRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public boolean noProjects() {
        return jdbc.sql("select count(*) from project").query(Long.class).single() == 0;
    }

    public boolean exists(long projectId) {
        return jdbc.sql("select count(*) from project where id = ?").param(projectId).query(Long.class).single() > 0;
    }

    public long insertProject(String code, String name) {
        return jdbc.sql("insert into project (code, name) values (?, ?) returning id").param(code).param(name)
                .query(Long.class).single();
    }

    public List<ProjectView> projects() {
        return jdbc.sql("select id, code, name, hidden_types, remind_days from project order by id")
                .query((rs, n) -> new ProjectView(rs.getLong(1), rs.getString(2), rs.getString(3),
                        java.util.List.of((String[]) rs.getArray(4).getArray()), rs.getInt(5))).list();
    }

    public void setHiddenTypes(long projectId, java.util.List<String> types) {
        jdbc.sql("update project set hidden_types = ? where id = ?").param(types.toArray(String[]::new)).param(projectId).update();
    }

    public void setRemindDays(long projectId, int days) {
        jdbc.sql("update project set remind_days = ? where id = ?").param(days).param(projectId).update();
    }

    private static BizView bizRow(java.sql.ResultSet rs, int n) throws java.sql.SQLException {
        return new BizView(rs.getLong("id"), rs.getLong("project_id"), rs.getString("code"), rs.getString("name"),
                rs.getBoolean("active"), rs.getString("sort_key"), rs.getObject("parent_id", Long.class));
    }

    private static final String BIZ_COLS = "id, project_id, code, name, active, sort_key, parent_id";

    /** The project's 업무 in tree order ({@link BizTree#preorder}). */
    public List<BizView> biz(long projectId) {
        return BizTree.preorder(jdbc.sql("select " + BIZ_COLS + " from biz where project_id = ? order by sort_key, id")
                .param(projectId).query(ProjectRepository::bizRow).list());
    }

    public BizTree bizTree(long projectId) {
        return BizTree.of(jdbc.sql("select " + BIZ_COLS + " from biz where project_id = ?").param(projectId).query(ProjectRepository::bizRow).list());
    }

    public Optional<BizView> bizById(long projectId, long id) {
        return jdbc.sql("select " + BIZ_COLS + " from biz where project_id = ? and id = ?")
                .param(projectId).param(id).query(ProjectRepository::bizRow).optional();
    }

    /** The 업무 directly under {@code parentId} (null: the top), in order. */
    public List<BizView> children(long projectId, Long parentId) {
        return jdbc.sql("select " + BIZ_COLS + " from biz where project_id = ? and parent_id is not distinct from ?::bigint order by sort_key, id")
                .param(projectId).param(parentId).query(ProjectRepository::bizRow).list();
    }

    public Set<String> bizCodes(long projectId) {
        return new java.util.HashSet<>(jdbc.sql("select code from biz where project_id = ?").param(projectId).query(String.class).list());
    }

    /** One tree change at a time per project: sibling order and the generated codes are read, then written. */
    public void lockBiz(long projectId) {
        jdbc.sql("select id from project where id = ? for update").param(projectId).query(Long.class).optional();
    }

    public long insertBiz(long projectId, String code, String name, Long parentId, String sortKey) {
        return jdbc.sql("insert into biz (project_id, code, name, parent_id, sort_key) values (?, ?, ?, ?::bigint, ?) returning id")
                .param(projectId).param(code).param(name).param(parentId).param(sortKey).query(Long.class).single();
    }

    public void updateBiz(long id, String code, String name, boolean active) {
        jdbc.sql("update biz set code = ?, name = ?, active = ? where id = ?").param(code).param(name).param(active).param(id).update();
    }

    public void placeBiz(long id, Long parentId, String sortKey) {
        jdbc.sql("update biz set parent_id = ?::bigint, sort_key = ? where id = ?").param(parentId).param(sortKey).param(id).update();
    }

    private static SystemView systemRow(java.sql.ResultSet rs, int n) throws java.sql.SQLException {
        return new SystemView(rs.getLong("id"), rs.getLong("project_id"), rs.getString("name"), rs.getString("sort_key"));
    }

    public List<SystemView> systems(long projectId) {
        return jdbc.sql("select id, project_id, name, sort_key from current_system where project_id = ? order by sort_key, id")
                .param(projectId).query(ProjectRepository::systemRow).list();
    }

    public Optional<SystemView> systemById(long projectId, long id) {
        return jdbc.sql("select id, project_id, name, sort_key from current_system where project_id = ? and id = ?")
                .param(projectId).param(id).query(ProjectRepository::systemRow).optional();
    }

    public long insertSystem(long projectId, String name) {
        return jdbc.sql("""
                insert into current_system (project_id, name, sort_key)
                values (?, ?, lpad(((select count(*) from current_system where project_id = ?) + 1)::text, 8, '0'))
                returning id""").param(projectId).param(name).param(projectId).query(Long.class).single();
    }

    public void renameSystem(long id, String name) {
        jdbc.sql("update current_system set name = ? where id = ?").param(name).param(id).update();
    }

    /** How many of the ids exist as 업무. */
    public int countBiz(Set<Long> ids) {
        if (ids.isEmpty()) return 0;
        return jdbc.sql("select count(*) from biz where id = any (?)").param(ids.toArray(Long[]::new))
                .query(Integer.class).single();
    }

    /** Adds one 업무 to those the user is assigned to. */
    public void addUserBiz(long userId, long bizId) {
        jdbc.sql("insert into user_biz (user_id, biz_id) values (?, ?) on conflict do nothing").param(userId).param(bizId).update();
    }

    public void replaceUserBiz(long userId, Set<Long> bizIds) {
        jdbc.sql("delete from user_biz where user_id = ?").param(userId).update();
        if (bizIds.isEmpty()) return;
        jdbc.sql("insert into user_biz (user_id, biz_id) select ?, unnest(?::bigint[])").param(userId)
                .param(bizIds.toArray(Long[]::new)).update();
    }

    /** user id to assigned 업무 ids, for the project's 업무 only. */
    public java.util.Map<Long, List<Long>> userBizByProject(long projectId) {
        var out = new java.util.LinkedHashMap<Long, List<Long>>();
        jdbc.sql("""
                select ub.user_id, ub.biz_id from user_biz ub join biz b on b.id = ub.biz_id
                where b.project_id = ? order by ub.user_id, b.sort_key""").param(projectId)
                .query((rs, n) -> {
                    out.computeIfAbsent(rs.getLong(1), k -> new java.util.ArrayList<>()).add(rs.getLong(2));
                    return null;
                }).list();
        return out;
    }

    public boolean userExists(long userId) {
        return jdbc.sql("select count(*) from app_user where id = ?").param(userId).query(Long.class).single() > 0;
    }
}
