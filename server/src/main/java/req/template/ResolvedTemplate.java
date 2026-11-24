package req.template;

import java.util.List;
import req.meta.ItemType;

public record ResolvedTemplate(ItemType type, int version, List<String> statuses, List<FieldDef> fields) {}
