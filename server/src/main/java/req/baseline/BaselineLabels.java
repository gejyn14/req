package req.baseline;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import req.meta.ItemType;
import req.project.BizTree;
import req.template.FieldDef;
import req.template.ResolvedTemplate;
import req.template.TemplateService;

/**
 * Everything needed to read a baseline later, frozen when it was taken (stored as {@code baseline.labels}): the names its
 * ids stand for, every item type's template as it was, and each 업무's parent then ({@code bizParents}: null in one taken
 * before 업무 had parents).
 */
public record BaselineLabels(FrozenNames names, Map<ItemType, FrozenTemplate> templates, Map<Long, Long> bizParents) {

    /** 업무 and 현행 시스템 of the project, and the users the copied items name (담당자 and USER fields), by id. */
    public record FrozenNames(Map<Long, String> biz, Map<Long, String> systems, Map<Long, String> users) {}

    /** The 업무 and those above it as they stood then, nearest first. */
    public List<Long> lineage(Long bizId) {
        return new BizTree(bizParents == null ? Map.of() : bizParents).lineage(bizId);
    }

    /** One template: every field, those one 업무 added among them, and what each 업무 hid. */
    public record FrozenTemplate(int version, List<String> statuses, List<FieldDef> fields, Map<Long, Set<String>> hiddenByBiz) {

        /** The template as the items of one 업무 saw it ({@code lineage}: it and those above it), by the rule of {@link TemplateService#resolve}. */
        public ResolvedTemplate resolve(ItemType type, List<Long> lineage) {
            Set<String> hidden = new LinkedHashSet<>();
            for (Long b : lineage) hidden.addAll(hiddenByBiz.getOrDefault(b, Set.of()));
            return new ResolvedTemplate(type, version, statuses,
                    fields.stream().filter(f -> TemplateService.shows(f.bizId(), f.key(), lineage, hidden)).toList(), false);
        }
    }
}
