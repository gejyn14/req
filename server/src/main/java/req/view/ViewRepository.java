package req.view;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.ItemType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** SQL for saved_view. */
@Repository
public class ViewRepository {

    /** A stored view; {@code config} is its JSON text. */
    public record ViewRow(long id, long projectId, String type, String name, Long ownerId, Long bizId, String config, long createdBy,
            Instant updatedAt) {}

    private static final String COLS = "id, project_id, item_type, name, owner_id, biz_id, config::text, created_by, updated_at";

    private final JdbcClient jdbc;
    private final JsonMapper json;

    public ViewRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    private ViewRow row(java.sql.ResultSet rs, int n) throws java.sql.SQLException {
        return new ViewRow(rs.getLong(1), rs.getLong(2), rs.getString(3), rs.getString(4), rs.getObject(5, Long.class),
                rs.getObject(6, Long.class), rs.getString(7), rs.getLong(8), rs.getTimestamp(9).toInstant());
    }

    /** The user's own views of the type, then every 업무's shared ones. */
    public List<ViewRow> visible(long projectId, ItemType type, long userId) {
        return jdbc.sql("select " + COLS + """
                 from saved_view where project_id = ? and item_type = ? and (owner_id = ? or biz_id is not null)
                order by owner_id is null, biz_id, name, id""")
                .param(projectId).param(type.name()).param(userId).query(this::row).list();
    }

    public Optional<ViewRow> find(long id) {
        return jdbc.sql("select " + COLS + " from saved_view where id = ?").param(id).query(this::row).optional();
    }

    public long insert(long projectId, ItemType type, String name, Long ownerId, Long bizId, JsonNode config, long createdBy,
            Instant now) {
        return jdbc.sql("""
                insert into saved_view (project_id, item_type, name, owner_id, biz_id, config, created_by, updated_at)
                values (?, ?, ?, ?, ?, ?::jsonb, ?, ?) returning id""")
                .param(projectId).param(type.name()).param(name).param(ownerId).param(bizId).param(json.writeValueAsString(config))
                .param(createdBy).param(Timestamp.from(now)).query(Long.class).single();
    }

    public void update(long id, String name, JsonNode config, Instant now) {
        jdbc.sql("update saved_view set name = ?, config = ?::jsonb, updated_at = ? where id = ?")
                .param(name).param(json.writeValueAsString(config)).param(Timestamp.from(now)).param(id).update();
    }

    public void delete(long id) {
        jdbc.sql("delete from saved_view where id = ?").param(id).update();
    }

    public boolean projectExists(long projectId) {
        return jdbc.sql("select exists (select 1 from project where id = ?)").param(projectId).query(Boolean.class).single();
    }

    public boolean bizInProject(long projectId, long bizId) {
        return jdbc.sql("select exists (select 1 from biz where id = ? and project_id = ?)").param(bizId).param(projectId)
                .query(Boolean.class).single();
    }

    public JsonNode parse(String config) {
        return json.readTree(config);
    }

    /** The UTF-8 size of the JSON as stored. */
    public int size(JsonNode config) {
        return json.writeValueAsBytes(config).length;
    }
}
