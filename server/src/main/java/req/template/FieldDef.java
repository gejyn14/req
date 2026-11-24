package req.template;

import java.util.Map;
import req.meta.FieldType;

/**
 * One field of a template. {@code options} is {@code {"choices":[...]}} for SELECT and MULTI_SELECT and
 * {@code {"refType":"PROGRAM"}} for ITEM_REF. {@code bizId} is null for a project-wide field.
 */
public record FieldDef(String key, String label, FieldType type, Map<String, Object> options, boolean required, Long bizId) {}
