package req.project;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** One project's 업무 by parent: what is above and below an 업무. */
public record BizTree(Map<Long, Long> parents) {

    public static BizTree of(Collection<BizView> biz) {
        Map<Long, Long> m = new HashMap<>();
        for (BizView b : biz) m.put(b.id(), b.parentId());
        return new BizTree(m);
    }

    /** The 업무 and every one above it, nearest first; empty for null. */
    public List<Long> lineage(Long id) {
        List<Long> out = new ArrayList<>();
        for (Long at = id; at != null && !out.contains(at); at = parents.get(at)) out.add(at);
        return out;
    }

    /** The 업무 named and every one under them. */
    public Set<Long> withDescendants(Collection<Long> ids) {
        Map<Long, List<Long>> children = new HashMap<>();
        parents.forEach((id, parent) -> {
            if (parent != null) children.computeIfAbsent(parent, k -> new ArrayList<>()).add(id);
        });
        Set<Long> out = new LinkedHashSet<>();
        List<Long> todo = new ArrayList<>(ids);
        while (!todo.isEmpty()) {
            Long id = todo.removeLast();
            if (id == null || !out.add(id)) continue;
            todo.addAll(children.getOrDefault(id, List.of()));
        }
        return out;
    }

    /** The 업무 in tree order: each one, then those under it, siblings in the order given (sort_key). */
    public static List<BizView> preorder(List<BizView> bySortKey) {
        Set<Long> ids = new HashSet<>();
        for (BizView b : bySortKey) ids.add(b.id());
        Map<Long, List<BizView>> under = new HashMap<>();
        List<BizView> roots = new ArrayList<>();
        for (BizView b : bySortKey) {
            if (b.parentId() == null || !ids.contains(b.parentId())) roots.add(b);
            else under.computeIfAbsent(b.parentId(), k -> new ArrayList<>()).add(b);
        }
        List<BizView> out = new ArrayList<>(bySortKey.size());
        List<BizView> todo = new ArrayList<>(roots.reversed());
        while (!todo.isEmpty()) {
            BizView b = todo.removeLast();
            out.add(b);
            todo.addAll(under.getOrDefault(b.id(), List.of()).reversed());
        }
        return out;
    }
}
