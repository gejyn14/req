package req.matrix;

import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import req.meta.ItemType;
import req.template.TemplateService.Required;
import tools.jackson.databind.json.JsonMapper;

/**
 * SQL over a project's live items, alias {@code i}: not deleted, and a child's parent not deleted either ({@code p} is
 * that parent when it is deleted). Both the 추적표 and the usage page read through it, so they count the same items and
 * the same 문서화 미완료.
 */
public final class LiveItems {

    /**
     * Only a deleted parent joins. Joined on every parent, a full read hashed all 71,000 items of R1's project: the
     * 추적표's items read took 42 to 49 ms against 27 this way, and its 문서화 미완료 read about 12 ms more.
     */
    public static final String PARENT_JOIN = "left join item p on p.id = i.parent_id and p.deleted_at is not null";
    /** Binds nothing. */
    public static final String FROM = "item i " + PARENT_JOIN;
    /** Binds the project. */
    public static final String WHERE = "i.project_id = ? and i.deleted_at is null and p.id is null";

    private LiveItems() {}

    /** The types whose content is their document, as an SQL list. */
    private static final String DOCUMENT_BODIES = Arrays.stream(ItemType.values()).filter(t -> t.body() == ItemType.Body.DOCUMENT)
            .map(t -> "'" + t.name() + "'").collect(Collectors.joining(", ", "(", ")"));

    /**
     * {@code select <columns>} over the live items with a field empty that {@link req.template.TemplateService#required}
     * names for their type and 업무, or with no text in their document when it is their content (required names those
     * types too); a {@code group by} may follow. Binds {@link #requiredKeys}, then the project.
     */
    public static String undocumented(String columns) {
        // Materialized, each key array is built once; inlined, the planner builds it again for every item (about 2x on
        // 50k items). The document is a join: as a not-exists subplan its estimate passed jit_above_cost, and JIT took
        // longer than the query. jsonb_exists_all is the ?& operator, whose ? JDBC would take for a parameter.
        return "with req as materialized (select r.key as k, array(select jsonb_array_elements_text(r.value)) as keys "
                + "from jsonb_each(?::jsonb) r) select " + columns + " from item i join req on req.k = i.item_type || ':' || coalesce(i.biz_id::text, '') "
                + PARENT_JOIN + " left join doc d on d.item_id = i.id where " + WHERE
                + " and (not jsonb_exists_all(i.fields, req.keys) or i.item_type in " + DOCUMENT_BODIES + " and coalesce(d.text, '') = '')";
    }

    /** The first parameter of {@link #undocumented}. */
    public static String requiredKeys(JsonMapper json, List<Required> required) {
        Map<String, List<String>> keys = new LinkedHashMap<>();
        for (Required r : required) keys.put(r.type().name() + ":" + (r.bizId() == null ? "" : r.bizId()), r.keys());
        return json.writeValueAsString(keys);
    }
}
