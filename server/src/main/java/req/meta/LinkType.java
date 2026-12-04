package req.meta;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/** Typed relations between items, with the item-type pairs each one may join. */
public enum LinkType {
    GOAL_REQ(pairs(ItemType.GOAL, ItemType.BIZ_REQ), "현업 요구사항", "RFP 요구사항", false, 1, Impact.DOWNSTREAM),
    REFINES(pairs(ItemType.BIZ_REQ, ItemType.BA_REQ), "BA 요구사항", "현업 요구사항", false, null, Impact.DOWNSTREAM),
    REQ_ITEM(reqItemPairs(), "산출물", "관련 요구사항", false, null, Impact.DOWNSTREAM, "note"),
    GOAL_IT(pairs(ItemType.GOAL, ItemType.IT_REQ), "IT 요건", "RFP 요구사항", false, 1, Impact.DOWNSTREAM),
    GOAL_BA(pairs(ItemType.GOAL, ItemType.BA_REQ), "BA 요구사항", "RFP 요구사항", false, 1, Impact.DOWNSTREAM),
    IT_BA(pairs(ItemType.IT_REQ, ItemType.BA_REQ), "관련 BA 요구사항", "관련 IT 요건", false, null, Impact.NONE),
    USES(usesPairs(), "사용", "사용처", false, null, Impact.UPSTREAM, "crud"),
    MAPS(pairs(ItemType.ENTITY, ItemType.TABLE), "물리 테이블", "논리 엔터티", false, null, Impact.DOWNSTREAM),
    TESTS(testsPairs(), "단위테스트", "테스트 대상", false, null, Impact.DOWNSTREAM),
    DESCRIBES(pairs(ItemType.PROCESS, ItemType.PROGRAM), "구현 프로그램", "프로세스명세서", false, null, Impact.DOWNSTREAM),
    ERD_REL(List.of(new Pair(ItemType.ENTITY, ItemType.ENTITY), new Pair(ItemType.TABLE, ItemType.TABLE)),
            "관계", "관계", true, null, Impact.NONE, "cardinality", "label");

    public record Pair(ItemType from, ItemType to) {}

    /**
     * How an 영향확인 flag travels along the link (P4): DOWNSTREAM from → to (a requirement to what realizes it), UPSTREAM
     * to → from (a 테이블 change reaches the 프로그램 that uses it), NONE not at all.
     */
    public enum Impact { DOWNSTREAM, UPSTREAM, NONE }

    private final List<Pair> allowedPairs;
    private final String forwardLabel;
    private final String reverseLabel;
    private final boolean lateral;
    private final Integer maxIncomingPerTarget;
    private final Impact impact;
    private final Set<String> attrKeys;

    LinkType(List<Pair> allowedPairs, String forwardLabel, String reverseLabel, boolean lateral,
            Integer maxIncomingPerTarget, Impact impact, String... attrKeys) {
        this.allowedPairs = allowedPairs;
        this.forwardLabel = forwardLabel;
        this.reverseLabel = reverseLabel;
        this.lateral = lateral;
        this.maxIncomingPerTarget = maxIncomingPerTarget;
        this.impact = impact;
        this.attrKeys = Set.of(attrKeys);
    }

    public Impact impact() {
        return impact;
    }

    private static List<Pair> pairs(ItemType from, ItemType to) {
        return List.of(new Pair(from, to));
    }

    /** A BA 요구사항 or an IT 요건 to each 산출물 and child that carries it. */
    private static List<Pair> reqItemPairs() {
        var out = new ArrayList<Pair>();
        for (ItemType from : List.of(ItemType.BA_REQ, ItemType.IT_REQ)) {
            for (ItemType t : ItemType.values()) {
                if (t.kind() == ItemType.Kind.DELIVERABLE || t.kind() == ItemType.Kind.CHILD) out.add(new Pair(from, t));
            }
        }
        return List.copyOf(out);
    }

    private static List<Pair> usesPairs() {
        return List.of(new Pair(ItemType.SCREEN, ItemType.PROGRAM), new Pair(ItemType.SCREEN, ItemType.PROCESS), new Pair(ItemType.PROGRAM, ItemType.PROGRAM),
                new Pair(ItemType.PROGRAM, ItemType.TABLE), new Pair(ItemType.PROGRAM, ItemType.INTERFACE));
    }

    private static List<Pair> testsPairs() {
        var out = new ArrayList<Pair>();
        for (ItemType t : ItemType.values()) {
            if (t.tested()) out.add(new Pair(t, ItemType.UNIT_TEST));
        }
        return List.copyOf(out);
    }

    public List<Pair> allowedPairs() {
        return allowedPairs;
    }

    public String forwardLabel() {
        return forwardLabel;
    }

    public String reverseLabel() {
        return reverseLabel;
    }

    public boolean lateral() {
        return lateral;
    }

    /** Null means unlimited. */
    public Integer maxIncomingPerTarget() {
        return maxIncomingPerTarget;
    }

    public Set<String> attrKeys() {
        return attrKeys;
    }

    public boolean allows(ItemType from, ItemType to) {
        return allowedPairs.contains(new Pair(from, to));
    }
}
