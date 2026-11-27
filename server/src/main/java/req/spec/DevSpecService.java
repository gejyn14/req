package req.spec;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.baseline.BaselineService;
import req.baseline.ShownChanges;
import req.comment.CommentService;
import req.doc.DocService;
import req.impact.ImpactService;
import req.item.ItemDto;
import req.item.ItemService;
import req.link.Reach;
import req.link.Reach.Hop;
import req.link.TraceService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.spec.DevSpec.Part;
import req.spec.DevSpec.Section;
import req.spec.DevSpec.SpecItem;
import req.spec.DevSpec.Template;
import req.spec.DevSpec.Via;
import req.template.TemplateService;

/**
 * 개발 명세: one item with everything needed to build it, assembled from the reads the rest of the app uses (the item and
 * its children, {@link TraceService#reach}, 영향확인 reasons, open comment counts, templates). Reading is open to everyone
 * signed in, as every item read is; only live items show, as in 연결 보기.
 */
@Service
public class DevSpecService {

    private static final Comparator<SpecItem> BY_CODE = Comparator.comparing((SpecItem s) -> s.item().code()).thenComparingLong(s -> s.item().id());

    private final ItemService items;
    private final TraceService traces;
    private final ImpactService impact;
    private final CommentService comments;
    private final TemplateService templates;
    private final DocService docs;
    private final BaselineService baselines;

    public DevSpecService(ItemService items, TraceService traces, ImpactService impact, CommentService comments, TemplateService templates,
            DocService docs, BaselineService baselines) {
        this.items = items;
        this.traces = traces;
        this.impact = impact;
        this.comments = comments;
        this.templates = templates;
        this.docs = docs;
        this.baselines = baselines;
    }

    /**
     * One read-only REPEATABLE READ transaction, so the counts and flags belong to the items and links shown: a change
     * that commits midway is wholly out. 404 when the item is missing or not live. {@code baselineId}: also what of the
     * page changed since that 기준선 (404 for another project's).
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public DevSpec spec(long itemId, Long baselineId) {
        long projectId = items.projectOf(itemId);
        ItemDto root = items.get(itemId);
        List<ItemDto> rootChildren = items.children(List.of(itemId)).getOrDefault(itemId, List.of());
        Reach reach = traces.reach(itemId, ids(rootChildren));

        Map<Long, List<Hop>> hopsByItem = reach.hops().stream()
                .collect(Collectors.groupingBy(h -> h.item().id(), LinkedHashMap::new, Collectors.toList()));
        Map<Long, Part> parts = new LinkedHashMap<>();
        hopsByItem.forEach((id, hops) -> parts.put(id, hops.stream().map(DevSpecService::part).min(Comparator.naturalOrder()).orElseThrow()));
        List<Long> inFull = parts.keySet().stream().filter(id -> parts.get(id) != Part.USED_BY).toList();
        Map<Long, ItemDto> linked = items.get(parts.keySet()).stream().collect(Collectors.toMap(ItemDto::id, Function.identity()));
        Map<Long, List<ItemDto>> children = items.children(inFull);

        Map<Part, Map<ItemType, List<SpecItem>>> placed = new EnumMap<>(Part.class);
        hopsByItem.forEach((id, hops) -> placed.computeIfAbsent(parts.get(id), k -> new EnumMap<>(ItemType.class))
                .computeIfAbsent(hops.get(0).item().type(), k -> new ArrayList<>())
                .add(new SpecItem(linked.get(id), hops.stream().map(h -> via(h, itemId)).toList(), children.getOrDefault(id, List.of()))));
        List<Section> sections = new ArrayList<>();
        placed.forEach((part, byType) -> byType.forEach((type, list) -> sections.add(new Section(part, type, list.stream().sorted(BY_CODE).toList()))));

        Set<Long> all = new LinkedHashSet<>();
        all.add(itemId);
        all.addAll(ids(rootChildren));
        all.addAll(parts.keySet());
        children.values().forEach(c -> all.addAll(ids(c)));
        Map<Long, Map<String, Integer>> threads = comments.openCounts(all);
        ShownChanges since = null;
        if (baselineId != null) {
            List<ItemDto> shown = new ArrayList<>(List.of(root));
            shown.addAll(linked.values());
            Map<Long, List<ItemDto>> rows = new LinkedHashMap<>(children);
            rows.put(itemId, rootChildren);
            since = baselines.shown(projectId, baselineId, shown, rows);
        }
        return new DevSpec(new SpecItem(root, List.of(), rootChildren), sections, templates(projectId, root, rootChildren, inFull, linked, children),
                impact.reasons(all), openComments(threads), threads, traces.reqLinked(all), docs.readable(all), since);
    }

    /**
     * Where a link puts the item it reaches: a requirement it leads up from, or a 프로세스명세서 that describes the root, is
     * ABOVE; an item that uses the root is USED_BY; everything else BELOW. An item reached by several links takes the first
     * part of theirs.
     */
    static Part part(Hop h) {
        if (!h.up()) return Part.BELOW;
        if (h.item().type().kind() == ItemType.Kind.REQUIREMENT || h.via() == LinkType.DESCRIBES) return Part.ABOVE;
        return h.via() == LinkType.USES ? Part.USED_BY : Part.BELOW;
    }

    private static Via via(Hop h, long rootId) {
        return new Via(h.via(), h.up(), h.attrs(), h.anchorId() == rootId ? null : h.anchorId());
    }

    /** What labels each item shown in full: its own type and 업무, and for children their type and their parent's 업무. */
    private List<Template> templates(long projectId, ItemDto root, List<ItemDto> rootChildren, List<Long> inFull, Map<Long, ItemDto> linked,
            Map<Long, List<ItemDto>> children) {
        record Key(ItemType type, Long bizId) {}
        Set<Key> keys = new LinkedHashSet<>();
        keys.add(new Key(root.type(), root.bizId()));
        if (!rootChildren.isEmpty()) keys.add(new Key(rootChildren.get(0).type(), root.bizId()));
        for (long id : inFull) {
            ItemDto it = linked.get(id);
            keys.add(new Key(it.type(), it.bizId()));
            List<ItemDto> c = children.get(id);
            if (c != null) keys.add(new Key(c.get(0).type(), it.bizId()));
        }
        return keys.stream().map(k -> new Template(k.bizId(), templates.resolve(projectId, k.type(), k.bizId()))).toList();
    }

    private static Map<Long, Integer> openComments(Map<Long, Map<String, Integer>> threads) {
        Map<Long, Integer> out = new LinkedHashMap<>();
        threads.forEach((id, byField) -> out.put(id, byField.values().stream().mapToInt(Integer::intValue).sum()));
        return out;
    }

    private static List<Long> ids(List<ItemDto> l) {
        return l.stream().map(ItemDto::id).toList();
    }
}
