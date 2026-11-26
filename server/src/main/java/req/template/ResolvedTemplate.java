package req.template;

import java.util.List;
import req.meta.ItemType;

/** {@code document}: items of the type have a co-edited document (the 문서 tab). */
public record ResolvedTemplate(ItemType type, int version, List<String> statuses, List<FieldDef> fields, boolean document) {}
