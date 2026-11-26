package req.diagram;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.ItemType;

/** SQL for diagram and diagram_node. */
@Repository
class DiagramRepository {

    private static final String COLS = "d.id, d.project_id, d.item_type, d.biz_id, d.name, d.version";

    private final JdbcClient jdbc;

    DiagramRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    private static Diagram diagram(ResultSet rs, int n) throws SQLException {
        return new Diagram(rs.getLong("id"), rs.getLong("project_id"), ItemType.valueOf(rs.getString("item_type")),
                rs.getObject("biz_id", Long.class), rs.getString("name"), rs.getLong("version"));
    }

    private static NodeView node(ResultSet rs, int n) throws SQLException {
        return new NodeView(rs.getLong("item_id"), rs.getDouble("x"), rs.getDouble("y"), rs.getBoolean("hidden"), rs.getLong("version"));
    }

    Optional<Diagram> find(long id) {
        return jdbc.sql("select " + COLS + " from diagram d where d.id = ?").param(id).query(DiagramRepository::diagram).optional();
    }

    /** The named diagrams of the type, by name. */
    List<Diagram> named(long projectId, ItemType type) {
        return jdbc.sql("select " + COLS + " from diagram d where d.project_id = ? and d.item_type = ? and d.name is not null order by d.name, d.id")
                .param(projectId).param(type.name()).query(DiagramRepository::diagram).list();
    }

    Optional<Diagram> bizView(long projectId, ItemType type, long bizId) {
        return jdbc.sql("select " + COLS + " from diagram d where d.project_id = ? and d.item_type = ? and d.biz_id = ? and d.name is null")
                .param(projectId).param(type.name()).param(bizId).query(DiagramRepository::diagram).optional();
    }

    /** Stores the 업무 view's row; false when it was there already (two first writers at once make one). */
    boolean insertBizView(long projectId, ItemType type, long bizId, long userId) {
        return jdbc.sql("""
                insert into diagram (project_id, item_type, biz_id, created_by) values (?, ?, ?, ?)
                on conflict (project_id, item_type, biz_id) where name is null do nothing""")
                .param(projectId).param(type.name()).param(bizId).param(userId).update() == 1;
    }

    long insertNamed(long projectId, ItemType type, Long bizId, String name, long userId) {
        return jdbc.sql("insert into diagram (project_id, item_type, biz_id, name, created_by) values (?, ?, ?, ?, ?) returning id")
                .param(projectId).param(type.name()).param(bizId).param(name).param(userId).query(Long.class).single();
    }

    void rename(long id, String name) {
        jdbc.sql("update diagram set name = ? where id = ?").param(name).param(id).update();
    }

    void delete(long id) {
        jdbc.sql("delete from diagram where id = ?").param(id).update();
    }

    /** Raises the version, holding the diagram's row until the transaction ends: writers of one diagram take turns. */
    long bump(long id) {
        return jdbc.sql("update diagram set version = version + 1 where id = ? returning version").param(id).query(Long.class).single();
    }

    /** The nodes whose item is live (a child's parent live too, which a top-level item has none of). */
    List<NodeView> liveNodes(long diagramId) {
        return jdbc.sql("""
                select n.item_id, n.x, n.y, n.hidden, n.version from diagram_node n join item i on i.id = n.item_id
                where n.diagram_id = ? and i.deleted_at is null order by n.item_id""")
                .param(diagramId).query(DiagramRepository::node).list();
    }

    /** Writes the nodes' whole state at {@code version}; returns them as written. */
    List<NodeView> upsert(long diagramId, Collection<NodeState> nodes, long version) {
        int n = nodes.size();
        Long[] items = new Long[n];
        Double[] xs = new Double[n];
        Double[] ys = new Double[n];
        Boolean[] hidden = new Boolean[n];
        int i = 0;
        for (NodeState s : nodes) {
            items[i] = s.itemId();
            xs[i] = s.x();
            ys[i] = s.y();
            hidden[i] = s.hidden();
            i++;
        }
        return jdbc.sql("""
                insert into diagram_node (diagram_id, item_id, x, y, hidden, version)
                select ?, t.item_id, t.x, t.y, t.hidden, ? from unnest(?::bigint[], ?::float8[], ?::float8[], ?::boolean[]) as t(item_id, x, y, hidden)
                on conflict (diagram_id, item_id) do update set x = excluded.x, y = excluded.y, hidden = excluded.hidden, version = excluded.version
                returning item_id, x, y, hidden, version""")
                .param(diagramId).param(version).param(items).param(xs).param(ys).param(hidden).query(DiagramRepository::node).list();
    }

    /** Of {@code ids}, each item of the project by whether it is of the type and live: absent when neither. */
    Map<Long, Boolean> ofType(long projectId, ItemType type, Collection<Long> ids) {
        return jdbc.sql("select i.id, i.deleted_at is null as live from item i where i.project_id = ? and i.item_type = ? and i.id = any(?)")
                .param(projectId).param(type.name()).param(ids.toArray(Long[]::new))
                .query((rs, n) -> Map.entry(rs.getLong("id"), rs.getBoolean("live"))).list().stream()
                .collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue));
    }

    Set<Long> hiddenItems(long diagramId) {
        return Set.copyOf(jdbc.sql("select item_id from diagram_node where diagram_id = ? and hidden").param(diagramId).query(Long.class).list());
    }
}
