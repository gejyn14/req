package req.matrix;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import req.flow.BuildReader;
import req.flow.BuildReader.Build;
import req.link.OriginLabel;
import req.matrix.TraceMatrixView.Column;
import req.matrix.TraceMatrixView.GapList;
import req.matrix.TraceMatrixView.Item;
import req.matrix.TraceMatrixView.NotApplicable;
import req.matrix.TraceMatrixView.Row;
import req.meta.ItemType;

/**
 * P6 as one pure function over one snapshot, in time linear in the items and links (plus the sorts).
 *
 * <p>Rows: per 현업 요구사항 in code order, one row per BA 요구사항 it is refined by (in code order), or one row with the BA
 * side blank when there is none; then each BA 요구사항 no 현업 요구사항 refines, with the 현업 side blank; then each IT 요건
 * (I1) in code order under its RFP 요구사항, with the 현업 side blank. A row holds the requirement's REQ_ITEM targets and
 * the 프로그램 its 프로세스명세서 describe (DESCRIBES), so the chain reads requirement, 프로세스명세서, 프로그램.
 *
 * <p>Gaps:
 * <ul>
 *   <li>BIZ_WITHOUT_BA: a 현업 요구사항 no BA 요구사항 refines.</li>
 *   <li>BA_WITHOUT_DELIVERABLE: a BA 요구사항 with no REQ_ITEM target.</li>
 *   <li>IT_WITHOUT_DELIVERABLE: an IT 요건 with no REQ_ITEM target and no 해당 없음.</li>
 *   <li>NEW_WITHOUT_REQ: a 신규 산출물 or child that no row names, a child also not through its parent, and that has no
 *       해당 없음 of its own (a parent's does not cover its children). A 단위테스트 a row names through TESTS has its
 *       requirement there.</li>
 *   <li>UNTESTED: a {@linkplain ItemType#tested() tested} 산출물 whose 구분, or a child's, is 변경 or 신규, with no TESTS
 *       to a 단위테스트. The 산출물 is listed, never the child.</li>
 *   <li>UNDOCUMENTED, IMPACT: the source's undocumented and flagged items.</li>
 * </ul>
 * The items NEW_WITHOUT_REQ or IT_WITHOUT_DELIVERABLE would list but for their 해당 없음 are the view's notApplicable.
 * Lists name items in the order of their 산출물 type, then code, a child right after its parent.
 */
final class TraceMatrixBuilder {

    private static final List<Column> COLUMNS = Arrays.stream(ItemType.values())
            .filter(t -> t.kind() == ItemType.Kind.DELIVERABLE && t != ItemType.UNIT_TEST).map(t -> new Column(t, t.label())).toList();
    private static final Set<String> TO_TEST = Set.of("변경", "신규");

    private final Map<Long, ItemFact> live = new HashMap<>();
    private final Map<Long, Long> goalOf = new HashMap<>();
    private final Map<Long, List<Long>> basOf = new HashMap<>();
    private final Set<Long> refined = new HashSet<>();
    private final Map<Long, List<Long>> targetsOf = new HashMap<>();
    private final Map<Long, Integer> reqLinksInto = new HashMap<>();
    private final Map<Long, List<Long>> testsOf = new HashMap<>();
    private final Map<Long, List<Long>> describedBy = new HashMap<>();
    private final Comparator<Long> byPlace = this::compare;

    private TraceMatrixBuilder(MatrixSource s) {
        for (ItemFact f : s.items()) live.put(f.id(), f);
        for (LinkFact l : s.links()) {
            if (!live.containsKey(l.from()) || !live.containsKey(l.to())) continue;
            switch (l.type()) {
                case GOAL_REQ, GOAL_IT, GOAL_BA -> goalOf.merge(l.to(), l.from(), Math::min);
                case REFINES -> {
                    basOf.computeIfAbsent(l.from(), k -> new ArrayList<>()).add(l.to());
                    refined.add(l.to());
                }
                case REQ_ITEM -> {
                    targetsOf.computeIfAbsent(l.from(), k -> new ArrayList<>()).add(l.to());
                    reqLinksInto.merge(l.to(), 1, Integer::sum);
                }
                case TESTS -> testsOf.computeIfAbsent(l.from(), k -> new ArrayList<>()).add(l.to());
                case DESCRIBES -> describedBy.computeIfAbsent(l.from(), k -> new ArrayList<>()).add(l.to());
                default -> {}
            }
        }
    }

    /** The 추적표 and the tally of the 산출물 it was built from. */
    static TraceMatrixService.Read read(Instant at, MatrixSource s) {
        TraceMatrixBuilder b = new TraceMatrixBuilder(s);
        return new TraceMatrixService.Read(b.view(at, s), b.tally(s));
    }

    private record Place(Long bizId, Long systemId, ItemType type) {}

    /** Each live 산출물 and child counted once, by 업무, 현행 시스템 and type, in no order. */
    private List<ItemTally> tally(MatrixSource s) {
        Map<Place, int[]> counts = new HashMap<>();
        for (ItemFact f : live.values()) {
            if (f.type().kind() == ItemType.Kind.REQUIREMENT) continue;
            int[] c = counts.computeIfAbsent(new Place(f.bizId(), f.systemId(), f.type()), k -> new int[5]);
            c[0]++;
            if (s.undocumented().contains(f.id())) c[1]++;
            switch (origin(f)) {
                case "신규" -> c[2]++;
                case "변경" -> c[3]++;
                default -> c[4]++;
            }
        }
        List<ItemTally> out = new ArrayList<>(counts.size());
        counts.forEach((k, c) -> out.add(new ItemTally(k.bizId(), k.systemId(), k.type(), c[0], c[1], c[2], c[3], c[4])));
        return out;
    }

    private TraceMatrixView view(Instant at, MatrixSource s) {
        List<Long> bizs = sortedOfType(ItemType.BIZ_REQ);
        List<Long> bas = sortedOfType(ItemType.BA_REQ);
        List<Long> its = sortedOfType(ItemType.IT_REQ);

        List<Row> rows = new ArrayList<>();
        for (long biz : bizs) {
            List<Long> refinedBy = sorted(basOf.getOrDefault(biz, List.of()));
            if (refinedBy.isEmpty()) rows.add(new Row(goalOf.get(biz), biz, null, Map.of(), List.of()));
            for (long ba : refinedBy) rows.add(row(goalOf.get(biz), biz, ba));
        }
        for (long ba : bas) if (!refined.contains(ba)) rows.add(row(goalOf.get(ba), null, ba));
        for (long it : its) rows.add(row(goalOf.get(it), null, it));

        Set<Long> inRows = new HashSet<>();
        for (Row r : rows) {
            r.cells().values().forEach(inRows::addAll);
            inRows.addAll(r.tests());
        }
        Set<Long> toTest = new HashSet<>();
        List<Long> newWithoutReq = new ArrayList<>();
        List<Long> setAside = new ArrayList<>();
        for (ItemFact f : live.values()) {
            if (f.type().kind() == ItemType.Kind.REQUIREMENT) continue;
            if (TO_TEST.contains(origin(f))) toTest.add(f.parentId() == null ? f.id() : f.parentId());
            boolean named = inRows.contains(f.id()) || f.parentId() != null && inRows.contains(f.parentId());
            if ("NEW".equals(f.origin()) && !named) (s.notApplicable().containsKey(f.id()) ? setAside : newWithoutReq).add(f.id());
        }
        List<Long> itWithoutDeliverable = new ArrayList<>();
        for (long it : its) {
            if (targetsOf.containsKey(it)) continue;
            (s.notApplicable().containsKey(it) ? setAside : itWithoutDeliverable).add(it);
        }
        List<Long> untested = new ArrayList<>();
        for (long id : toTest) {
            if (live.get(id).type().tested() && !testsOf.containsKey(id)) untested.add(id);
        }

        Map<Gap, List<Long>> gaps = new EnumMap<>(Gap.class);
        gaps.put(Gap.BIZ_WITHOUT_BA, bizs.stream().filter(id -> !basOf.containsKey(id)).toList());
        gaps.put(Gap.BA_WITHOUT_DELIVERABLE, bas.stream().filter(id -> !targetsOf.containsKey(id)).toList());
        gaps.put(Gap.IT_WITHOUT_DELIVERABLE, itWithoutDeliverable);
        gaps.put(Gap.NEW_WITHOUT_REQ, sorted(newWithoutReq));
        gaps.put(Gap.UNTESTED, sorted(untested));
        gaps.put(Gap.UNDOCUMENTED, sorted(liveOf(s.undocumented())));
        gaps.put(Gap.IMPACT, sorted(liveOf(s.flagged())));

        Map<Long, Item> items = new HashMap<>();
        for (Row r : rows) {
            name(items, r.goal());
            name(items, r.biz());
            name(items, r.req());
        }
        for (long id : inRows) name(items, id);
        gaps.values().forEach(ids -> ids.forEach(id -> name(items, id)));
        List<NotApplicable> notApplicable = sorted(setAside).stream().map(id -> {
            SetAside a = s.notApplicable().get(id);
            return new NotApplicable(id, Gap.setAsideFrom(live.get(id).type()), a.reason(), a.by(), a.at());
        }).toList();
        setAside.forEach(id -> name(items, id));

        List<GapList> lists = gaps.entrySet().stream().map(e -> new GapList(e.getKey(), e.getKey().label(), e.getValue())).toList();
        Map<Long, Build> builds = new HashMap<>();
        for (Row r : rows) if (r.req() != null) build(r.req()).ifPresent(x -> builds.put(r.req(), x));
        return new TraceMatrixView(at, COLUMNS, items, rows, lists, notApplicable, builds);
    }

    /** The requirement's 구현 진행 over its live REQ_ITEM targets, as BuildReader counts it; empty with no 산출물 linked. */
    private Optional<Build> build(long req) {
        int done = 0;
        int total = 0;
        for (long id : targetsOf.getOrDefault(req, List.of())) {
            ItemFact f = live.get(id);
            if (!BuildReader.counted(f.type())) continue;
            total++;
            if (BuildReader.done(f.type(), f.status())) done++;
        }
        return total == 0 ? Optional.empty() : Optional.of(new Build(done, total));
    }

    private Row row(Long goal, Long biz, long req) {
        Map<ItemType, Set<Long>> cells = new EnumMap<>(ItemType.class);
        Set<Long> tests = new HashSet<>();
        for (long id : targetsOf.getOrDefault(req, List.of())) {
            place(id, cells, tests);
            for (long d : describedBy.getOrDefault(id, List.of())) if (live.containsKey(d)) place(d, cells, tests);
        }
        Map<ItemType, List<Long>> out = new EnumMap<>(ItemType.class);
        cells.forEach((type, ids) -> out.put(type, sorted(ids)));
        return new Row(goal, biz, req, out, sorted(tests));
    }

    /** A 단위테스트 goes to the row's tests; anything else to its column, with the tests of it (a child's, of its parent). */
    private void place(long id, Map<ItemType, Set<Long>> cells, Set<Long> tests) {
        ItemFact f = live.get(id);
        if (f.type() == ItemType.UNIT_TEST) {
            tests.add(id);
            return;
        }
        cells.computeIfAbsent(f.type().parent() == null ? f.type() : f.type().parent(), k -> new HashSet<>()).add(id);
        tests.addAll(testsOf.getOrDefault(f.parentId() == null ? id : f.parentId(), List.of()));
    }

    /** The item and, for a child, its parent go into the view's items. */
    private void name(Map<Long, Item> items, Long id) {
        if (id == null || items.containsKey(id)) return;
        ItemFact f = live.get(id);
        items.put(id, new Item(f.id(), f.type(), f.code(), f.name(), f.status(), origin(f), f.bizId(), f.systemId(), f.parentId()));
        name(items, f.parentId());
    }

    private String origin(ItemFact f) {
        return OriginLabel.of(f.type(), f.origin(), reqLinksInto.getOrDefault(f.id(), 0));
    }

    private List<Long> liveOf(Set<Long> ids) {
        return ids.stream().filter(live::containsKey).toList();
    }

    private List<Long> sortedOfType(ItemType type) {
        return sorted(live.values().stream().filter(f -> f.type() == type).map(ItemFact::id).toList());
    }

    private List<Long> sorted(Collection<Long> ids) {
        var out = new ArrayList<>(ids);
        out.sort(byPlace);
        return out;
    }

    private int compare(long a, long b) {
        ItemFact x = live.get(a);
        ItemFact y = live.get(b);
        ItemFact tx = x.parentId() == null ? x : live.get(x.parentId());
        ItemFact ty = y.parentId() == null ? y : live.get(y.parentId());
        int c = Integer.compare(tx.type().ordinal(), ty.type().ordinal());
        if (c == 0) c = tx.code().compareTo(ty.code());
        if (c == 0) c = Long.compare(tx.id(), ty.id());
        if (c == 0) c = (x == tx ? "" : x.code()).compareTo(y == ty ? "" : y.code());
        return c != 0 ? c : Long.compare(a, b);
    }
}
