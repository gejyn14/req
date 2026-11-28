package req.template;

import java.util.Map;
import req.meta.FieldType;

/**
 * One field of a template. {@code options} is {@code {"choices":[...]}} for SELECT and MULTI_SELECT and
 * {@code {"refType":"PROGRAM"}} for ITEM_REF. {@code bizId} is null for a project-wide field. {@code help} is the 칸 설명 shown under the input (null: none).
 */
public record FieldDef(String key, String label, FieldType type, Map<String, Object> options, boolean required, Long bizId, String help) {

    /** A field with no 칸 설명. */
    public FieldDef(String key, String label, FieldType type, Map<String, Object> options, boolean required, Long bizId) {
        this(key, label, type, options, required, bizId, null);
    }
}
