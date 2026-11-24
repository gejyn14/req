package req.template;

import req.meta.ItemType;

/** Published (inside the changing transaction) after every template change. */
public record TemplateChangedEvent(long projectId, ItemType type, int version) {}
