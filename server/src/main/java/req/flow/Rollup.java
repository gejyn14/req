package req.flow;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import req.common.Josa;
import req.meta.BaReqStatus;
import req.meta.BizReqStatus;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * A parent's status computed from its children's, as Tuleap's triggers do, run by {@link FlowReactor} on the change
 * queue with the cause {@code AUTO:ROLLUP}. The children are the live items {@code link} leads to from the parent. While
 * the parent is at {@code to} or {@code back} (and only then), it moves to {@code to} when its children meet {@code when}
 * over {@code childStatuses}, and back to {@code back} when they no longer do: one child reopening reopens the parent.
 * With no live child it goes {@code back} when {@code noneGoesBack}, and otherwise stays as a person set it. Pure.
 */
record Rollup(String name, ItemType parent, LinkType link, ItemType child, When when, Set<String> childStatuses, String to, String back,
        boolean noneGoesBack) {

    /** Tuleap's trigger conditions: every child, or at least one. */
    enum When { ALL_OF, AT_LEAST_ONE }

    /** In order: a pass runs them one after the other, so a later rule sees what an earlier one wrote in the same pass. */
    static final List<Rollup> ROLLUPS = List.of(
            // P2 (once Flow.settle): a 현업 요구사항 at 분석중 or 반영완료 follows its BA 요구사항.
            new Rollup("BIZ_REFLECTED", ItemType.BIZ_REQ, LinkType.REFINES, ItemType.BA_REQ, When.ALL_OF, Set.of(BaReqStatus.CONFIRMED.label()),
                    BizReqStatus.REFLECTED.label(), BizReqStatus.ANALYZING.label(), true),
            // RFP 요구사항: 완료 once every 현업 요구사항 is 반영완료 or 반려. One without any keeps the status a person gave it.
            new Rollup("GOAL_DONE", ItemType.GOAL, LinkType.GOAL_REQ, ItemType.BIZ_REQ, When.ALL_OF,
                    Set.of(BizReqStatus.REFLECTED.label(), BizReqStatus.REJECTED.label()), "완료", "진행중", false));

    /** Where the parent at {@code current} goes, its live children at {@code children}; empty when it stays. */
    Optional<String> decide(String current, Collection<String> children) {
        if (!to.equals(current) && !back.equals(current)) return Optional.empty();
        if (children.isEmpty() && !noneGoesBack) return Optional.empty();
        String target = holds(children) ? to : back;
        return target.equals(current) ? Optional.empty() : Optional.of(target);
    }

    private boolean holds(Collection<String> children) {
        return switch (when) {
            case ALL_OF -> !children.isEmpty() && children.stream().allMatch(childStatuses::contains);
            case AT_LEAST_ONE -> children.stream().anyMatch(childStatuses::contains);
        };
    }

    /**
     * The parent's EVENT row beside the status it wrote: which rule, the status, and what held in words ("BA 요구사항이 모두
     * 확인완료입니다."), as Tuleap's follow-up says which condition held.
     */
    Map<String, Object> event(String target, Collection<String> children) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("rule", name);
        m.put("to", target);
        m.put("why", why(children));
        return m;
    }

    String why(Collection<String> children) {
        String statuses = String.join(" 또는 ", childStatuses.stream().sorted(this::byChildOrder).toList());
        String kids = child.label();
        if (children.isEmpty()) return "연결된 " + Josa.subject(kids) + " 없습니다.";
        boolean holds = holds(children);
        return switch (when) {
            case ALL_OF -> holds ? Josa.subject(kids) + " 모두 " + statuses + "입니다." : Josa.subject(statuses) + " 아닌 " + Josa.subject(kids) + " 있습니다.";
            case AT_LEAST_ONE -> statuses + "인 " + Josa.subject(kids) + (holds ? " 있습니다." : " 없습니다.");
        };
    }

    /** The child statuses in the order its type lists them. */
    private int byChildOrder(String a, String b) {
        List<String> order = child.defaultStatuses();
        return Integer.compare(order.indexOf(a), order.indexOf(b));
    }
}
