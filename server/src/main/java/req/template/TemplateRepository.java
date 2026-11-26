package req.template;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.FieldType;
import req.meta.ItemType;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/** SQL for template, template_field and template_hidden. */
@Repository
public class TemplateRepository {

    public record TemplateRow(long id, int version, List<String> statuses, boolean document) {}

    public record FieldRow(long id, Long bizId, String key, String label, FieldType type, Map<String, Object> options,
            boolean required, String sortKey, boolean deleted) {
        FieldDef def() {
            return new FieldDef(key, label, type, options, required, bizId);
        }
    }

    private static final String FIELD_COLS = "id, biz_id, key, label, field_type, options::text, required, sort_key, deleted_at is not null";

    private final JdbcClient jdbc;
    private final JsonMapper json;

    public TemplateRepository(JdbcClient jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    private String toJson(Object o) {
        return json.writeValueAsString(o);
    }

    private FieldRow fieldRow(java.sql.ResultSet rs, int n) throws java.sql.SQLException {
        Long biz = rs.getObject("biz_id", Long.class);
        return new FieldRow(rs.getLong("id"), biz, rs.getString("key"), rs.getString("label"),
                FieldType.valueOf(rs.getString("field_type")),
                json.readValue(rs.getString(6), new TypeReference<Map<String, Object>>() {}), rs.getBoolean("required"),
                rs.getString("sort_key"), rs.getBoolean(9));
    }

    public Optional<TemplateRow> template(long projectId, ItemType type, boolean lock) {
        return jdbc.sql("select id, version, statuses::text, document from template where project_id = ? and item_type = ?"
                + (lock ? " for update" : "")).param(projectId).param(type.name())
                .query((rs, n) -> new TemplateRow(rs.getLong(1), rs.getInt(2),
                        json.readValue(rs.getString(3), new TypeReference<List<String>>() {}), rs.getBoolean(4)))
                .optional();
    }

    /** The new template id, or empty when the project already has one for the type. */
    public Optional<Long> insertTemplate(long projectId, ItemType type, List<String> statuses, boolean document) {
        return jdbc.sql("""
                insert into template (project_id, item_type, statuses, document) values (?, ?, ?::jsonb, ?)
                on conflict (project_id, item_type) do nothing returning id""")
                .param(projectId).param(type.name()).param(toJson(statuses)).param(document).query(Long.class).optional();
    }

    public long insertField(long templateId, Long bizId, String key, String label, FieldType type, Map<String, Object> options,
            boolean required, String sortKey) {
        return jdbc.sql("""
                insert into template_field (template_id, biz_id, key, label, field_type, options, required, sort_key)
                values (?, ?, ?, ?, ?, ?::jsonb, ?, ?) returning id""")
                .param(templateId).param(bizId).param(key).param(label).param(type.name()).param(toJson(options))
                .param(required).param(sortKey).query(Long.class).single();
    }

    public void setKey(long fieldId, String key) {
        jdbc.sql("update template_field set key = ? where id = ?").param(key).param(fieldId).update();
    }

    public List<FieldRow> liveFields(long templateId) {
        return jdbc.sql("select " + FIELD_COLS + " from template_field where template_id = ? and deleted_at is null order by sort_key, id")
                .param(templateId).query(this::fieldRow).list();
    }

    public Optional<FieldRow> liveField(long templateId, String key) {
        return jdbc.sql("select " + FIELD_COLS + " from template_field where template_id = ? and key = ? and deleted_at is null")
                .param(templateId).param(key).query(this::fieldRow).optional();
    }

    /** The highest sort_key number used so far (live or deleted), 0 for none. */
    public int maxSortNumber(long templateId) {
        return jdbc.sql("select coalesce(max(sort_key::int), 0) from template_field where template_id = ?")
                .param(templateId).query(Integer.class).single();
    }

    public void updateField(long fieldId, String label, Map<String, Object> options, boolean required) {
        jdbc.sql("update template_field set label = ?, options = ?::jsonb, required = ? where id = ?")
                .param(label).param(toJson(options)).param(required).param(fieldId).update();
    }

    public void setFieldType(long fieldId, FieldType type, Map<String, Object> options) {
        jdbc.sql("update template_field set field_type = ?, options = ?::jsonb where id = ?")
                .param(type.name()).param(toJson(options)).param(fieldId).update();
    }

    /** Whether a live item of the type holds a non-null value under the key. */
    public boolean fieldInUse(long projectId, ItemType type, String key) {
        return jdbc.sql("""
                select exists (select 1 from item where project_id = ? and item_type = ? and deleted_at is null
                  and fields -> ?::text is not null and fields -> ?::text <> 'null'::jsonb)""")
                .param(projectId).param(type.name()).param(key).param(key).query(Boolean.class).single();
    }

    public void softDelete(long fieldId, java.time.Instant now) {
        jdbc.sql("update template_field set deleted_at = ? where id = ?")
                .param(java.sql.Timestamp.from(now)).param(fieldId).update();
    }

    public void setSortKey(long fieldId, String sortKey) {
        jdbc.sql("update template_field set sort_key = ? where id = ?").param(sortKey).param(fieldId).update();
    }

    public Set<String> hidden(long templateId, long bizId) {
        return Set.copyOf(jdbc.sql("select field_key from template_hidden where template_id = ? and biz_id = ?")
                .param(templateId).param(bizId).query(String.class).list());
    }

    public void replaceHidden(long templateId, long bizId, Set<String> keys) {
        jdbc.sql("delete from template_hidden where template_id = ? and biz_id = ?").param(templateId).param(bizId).update();
        for (String k : keys) {
            jdbc.sql("insert into template_hidden (template_id, biz_id, field_key) values (?, ?, ?)")
                    .param(templateId).param(bizId).param(k).update();
        }
    }

    public void setStatuses(long templateId, List<String> statuses) {
        jdbc.sql("update template set statuses = ?::jsonb where id = ?").param(toJson(statuses)).param(templateId).update();
    }

    public int bumpVersion(long templateId) {
        return jdbc.sql("update template set version = version + 1 where id = ? returning version")
                .param(templateId).query(Integer.class).single();
    }

    public record TypedField(ItemType type, FieldRow field) {}

    public record Hidden(ItemType type, long bizId, String key) {}

    /** The required live fields of the project's templates, in field order. */
    public List<TypedField> requiredFields(long projectId) {
        return jdbc.sql("select " + FIELD_COLS + ", (select t.item_type from template t where t.id = template_id) as item_type"
                + " from template_field where template_id in (select id from template where project_id = ?) and required and deleted_at is null"
                + " order by sort_key, id")
                .param(projectId).query((rs, n) -> new TypedField(ItemType.valueOf(rs.getString("item_type")), fieldRow(rs, n))).list();
    }

    public List<Hidden> hiddenFields(long projectId) {
        return jdbc.sql("select t.item_type, h.biz_id, h.field_key from template t join template_hidden h on h.template_id = t.id where t.project_id = ?")
                .param(projectId).query((rs, n) -> new Hidden(ItemType.valueOf(rs.getString(1)), rs.getLong(2), rs.getString(3))).list();
    }

    public List<Long> bizIds(long projectId) {
        return jdbc.sql("select id from biz where project_id = ? order by id").param(projectId).query(Long.class).list();
    }

    public boolean bizInProject(long projectId, long bizId) {
        return jdbc.sql("select count(*) from biz where id = ? and project_id = ?").param(bizId).param(projectId)
                .query(Long.class).single() > 0;
    }

    public List<Long> projectsWithoutAllTemplates() {
        return jdbc.sql("select p.id from project p where (select count(*) from template t where t.project_id = p.id) < ?")
                .param(ItemType.values().length).query(Long.class).list();
    }
}
