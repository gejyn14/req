package req.baseline;

import java.util.List;
import java.util.Map;
import java.util.Set;
import req.meta.ItemType;
import req.template.FieldDef;
import req.template.ResolvedTemplate;
import req.template.TemplateService;

/**
 * Everything needed to read a baseline later, frozen when it was taken (stored as {@code baseline.labels}): the names its
 * ids stand for, and every item type's template as it was.
 */
public record BaselineLabels(FrozenNames names, Map<ItemType, FrozenTemplate> templates) {

    /** 업무 and 현행 시스템 of the project, and the users the copied items name (담당자 and USER fields), by id. */
    public record FrozenNames(Map<Long, String> biz, Map<Long, String> systems, Map<Long, String> users) {}

    /** One template: every field, those one 업무 added among them, and what each 업무 hid. */
    public record FrozenTemplate(int version, List<String> statuses, List<FieldDef> fields, Map<Long, Set<String>> hiddenByBiz) {

        /** The template as the items of one 업무 (null: none) saw it, by the rule of {@link TemplateService#resolve}. */
        public ResolvedTemplate resolve(ItemType type, Long bizId) {
            Set<String> hidden = bizId == null ? Set.of() : hiddenByBiz.getOrDefault(bizId, Set.of());
            return new ResolvedTemplate(type, version, statuses,
                    fields.stream().filter(f -> TemplateService.shows(f.bizId(), f.key(), bizId, hidden)).toList(), false);
        }
    }
}
