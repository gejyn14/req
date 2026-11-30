package req.template;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import req.meta.FieldType;
import req.meta.ItemType;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;

/** SQL for template, template_field, template_hidden and template_copy. */
@Repository
public class TemplateRepository {

    public record TemplateRow(long id, int version, List<String> statuses, boolean document) {}

    /** {@code copiedFrom}: on a field a template copy added, the key of the first field it copies (V47). */
    public record FieldRow(long id, Long bizId, String key, String label, FieldType type, Map<String, Object> options,
            boolean required, String sortKey, boolean deleted, String copiedFrom, String help) {
        FieldDef def() {
            return new FieldDef(key, label, type, options, required, bizId, help);
        }

        /** The field a copy chain started from: matched across 업무 whatever either side renamed it since. */
        String origin() {
            return copiedFrom == null ? key : copiedFrom;
        }
    }

    private static final String FIELD_COLS =
            "id, biz_id, key, label, field_type, options::text, required, sort_key, deleted_at is not null, copied_from, help";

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
                rs.getString("sort_key"), rs.getBoolean(9), rs.getString("copied_from"), rs.getString("help"));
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
            boolean required, String sortKey, String help) {
        return jdbc.sql("""
                insert into template_field (template_id, biz_id, key, label, field_type, options, required, sort_key, help)
                values (?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?) returning id""")
                .param(templateId).param(bizId).param(key).param(label).param(type.name()).param(toJson(options))
                .param(required).param(sortKey).param(help).query(Long.class).single();
    }

    public void setKey(long fieldId, String key) {
        jdbc.sql("update template_field set key = ? where id = ?").param(key).param(fieldId).update();
    }

    /** A field added after the project's seeding: its key is f and its id. */
    public String insertNewField(long templateId, Long bizId, String label, FieldType type, Map<String, Object> options,
            boolean required, String sortKey, String help) {
        long id = insertField(templateId, bizId, UUID.randomUUID().toString(), label, type, options, required, sortKey, help);
        String key = "f" + id;
        setKey(id, key);
        return key;
    }

    public void setCopiedFrom(long templateId, String key, String origin) {
        jdbc.sql("update template_field set copied_from = ? where template_id = ? and key = ?").param(origin).param(templateId).param(key).update();
    }

    /**
     * Per key, the live items of the type in the 업무 (a child by its parent's) holding a value under it; and under {@code ""},
     * those holding one under any of the keys.
     */
    public Map<String, Integer> filled(long projectId, ItemType type, long bizId, List<String> keys) {
        Map<String, Integer> out = new java.util.HashMap<>();
        jdbc.sql("""
                select k.key, count(*) filter (where i.fields -> k.key is not null and i.fields -> k.key <> 'null'::jsonb)
                from item i left join item par on par.id = i.parent_id cross join unnest(?::text[]) as k(key)
                where i.project_id = ? and i.item_type = ? and i.deleted_at is null and coalesce(i.biz_id, par.biz_id) = ?
                group by k.key""")
                .param(keys.toArray(String[]::new)).param(projectId).param(type.name()).param(bizId)
                .query((rs, n) -> Map.entry(rs.getString(1), rs.getInt(2))).list().forEach(e -> out.put(e.getKey(), e.getValue()));
        out.put("", jdbc.sql("""
                select count(*) from item i left join item par on par.id = i.parent_id
                where i.project_id = ? and i.item_type = ? and i.deleted_at is null and coalesce(i.biz_id, par.biz_id) = ?
                  and exists (select 1 from unnest(?::text[]) as k(key) where i.fields -> k.key is not null and i.fields -> k.key <> 'null'::jsonb)""")
                .param(projectId).param(type.name()).param(bizId).param(keys.toArray(String[]::new)).query(Integer.class).single());
        return out;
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

    public void updateField(long fieldId, String label, Map<String, Object> options, boolean required, String help) {
        jdbc.sql("update template_field set label = ?, options = ?::jsonb, required = ?, help = ? where id = ?")
                .param(label).param(toJson(options)).param(required).param(help).param(fieldId).update();
    }

    public void setFieldType(long fieldId, FieldType type, Map<String, Object> options) {
        jdbc.sql("update template_field set field_type = ?, options = ?::jsonb where id = ?")
                .param(type.name()).param(toJson(options)).param(fieldId).update();
    }

    /** A SELECT turned MULTI_SELECT: each item's one choice becomes a list of it. */
    public void wrapValues(long projectId, ItemType type, String key) {
        jdbc.sql("""
                update item set fields = jsonb_set(fields, array[?::text], jsonb_build_array(fields -> ?::text))
                where project_id = ? and item_type = ? and jsonb_typeof(fields -> ?::text) = 'string'""")
                .param(key).param(key).param(projectId).param(type.name()).param(key).update();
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

    /** What any of the 업무 hides. */
    public Set<String> hidden(long templateId, java.util.Collection<Long> bizIds) {
        if (bizIds.isEmpty()) return Set.of();
        return Set.copyOf(jdbc.sql("select distinct field_key from template_hidden where template_id = ? and biz_id = any(?)")
                .param(templateId).param(bizIds.toArray(Long[]::new)).query(String.class).list());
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

    // ---- template_copy (TemplateCopies)

    /** {@code changes}: the JSON of what the copy changed. Names are as they are now. */
    public record CopyRow(long id, long fromBiz, String fromName, long toBiz, String toName, long by, String byName, Instant at,
            Long undoneBy, String undoneByName, Instant undoneAt, String changes) {}

    private static final String COPY_SELECT = """
            select c.id, c.from_biz, fb.name, c.to_biz, tb.name, c.copied_by, cu.display_name, c.copied_at,
              c.undone_by, uu.display_name, c.undone_at, c.changes::text
            from template_copy c join biz fb on fb.id = c.from_biz join biz tb on tb.id = c.to_biz
              join app_user cu on cu.id = c.copied_by left join app_user uu on uu.id = c.undone_by
            """;

    private static CopyRow copyRow(ResultSet rs, int n) throws SQLException {
        Timestamp undone = rs.getTimestamp(11);
        return new CopyRow(rs.getLong(1), rs.getLong(2), rs.getString(3), rs.getLong(4), rs.getString(5), rs.getLong(6), rs.getString(7),
                rs.getTimestamp(8).toInstant(), rs.getObject(9, Long.class), rs.getString(10), undone == null ? null : undone.toInstant(),
                rs.getString(12));
    }

    public long insertCopy(long projectId, long fromBiz, long toBiz, Object changes, long by, Instant at) {
        return jdbc.sql("""
                insert into template_copy (project_id, from_biz, to_biz, changes, copied_by, copied_at)
                values (?, ?, ?, ?::jsonb, ?, ?) returning id""")
                .param(projectId).param(fromBiz).param(toBiz).param(toJson(changes)).param(by).param(Timestamp.from(at))
                .query(Long.class).single();
    }

    /** The copies into the 업무, newest first. */
    public List<CopyRow> copies(long projectId, long toBiz, int limit) {
        return jdbc.sql(COPY_SELECT + "where c.project_id = ? and c.to_biz = ? order by c.id desc limit ?")
                .param(projectId).param(toBiz).param(limit).query(TemplateRepository::copyRow).list();
    }

    public Optional<CopyRow> copy(long projectId, long id, boolean lock) {
        return jdbc.sql(COPY_SELECT + "where c.project_id = ? and c.id = ?" + (lock ? " for update of c" : ""))
                .param(projectId).param(id).query(TemplateRepository::copyRow).optional();
    }

    public void markUndone(long id, long by, Instant at) {
        jdbc.sql("update template_copy set undone_by = ?, undone_at = ? where id = ?").param(by).param(Timestamp.from(at)).param(id).update();
    }
}
