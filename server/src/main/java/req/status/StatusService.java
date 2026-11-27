package req.status;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import req.common.ApiException;
import req.common.SharedReads;
import req.matrix.Gap;
import req.matrix.TraceMatrixService;
import req.matrix.TraceMatrixView;
import req.meta.ItemType;
import req.project.BizView;
import req.project.ProjectService;
import req.project.SystemView;
import req.status.StatusRepository.Event;
import req.status.StatusRepository.Rows;
import req.status.StatusView.GapCount;
import req.status.StatusView.GapIds;
import req.status.StatusView.NotApplicableCount;
import req.status.StatusView.Place;
import req.status.StatusView.Week;
import req.status.WeeklyReport.Change;
import req.status.WeeklyReport.KindCount;
import req.status.WeeklyReport.Unrecorded;
import req.status.WeeklyReport.Waits;

/**
 * The 현황 and the 주간 보고, read from req's own data: live requirements by status, the 요구사항추적표's gap lists
 * ({@link TraceMatrixService}, so a count here is the length of the list it opens there), and recorded history.
 */
@Service
public class StatusService {

    /** The 주간 보고 page's changes per kind and waiting items per list; the workbook asks for more. */
    public static final int CHANGES_SHOWN = 100;
    public static final int WAITING_SHOWN = 10;
    public static final int MAX_WEEKS = 26;

    private static final Map<Gap, String> GAP_LABELS = labels(Gap.class, Gap::label);
    private static final Map<Kind, String> KIND_LABELS = labels(Kind.class, Kind::label);
    /** A virtual thread for each read that goes beside another. */
    private static final Executor BESIDE = Executors.newThreadPerTaskExecutor(Thread.ofVirtual().name("status-beside-", 0).factory());

    /** Which 업무 (empty: every 업무) and 현행 시스템 (null: every one). */
    public record Scope(Set<Long> bizIds, Long systemId) {

        boolean holds(Long bizId, Long systemId) {
            return (bizIds.isEmpty() || bizId != null && bizIds.contains(bizId)) && (this.systemId == null || this.systemId.equals(systemId));
        }
    }

    /** One item a gap list names, placed as the 누락 점검 filters place it: through itself. */
    private record GapItem(Gap gap, long id, ItemType type, Long bizId, Long systemId) {}

    /** {@code notApplicable}: the 해당 없음 items of 요구사항 없는 신규 항목, placed as its items are. */
    private record GapFacts(Instant at, List<GapItem> items, List<GapItem> notApplicable) {}

    private record GapPlace(Gap gap, Long bizId, ItemType type) {}

    /** What the 주간 보고 counts in one cell: a kind in one 업무. */
    private record Slot(Kind kind, Long bizId) {}

    private final StatusRepository repo;
    private final TraceMatrixService matrices;
    private final ProjectService projects;
    private final Clock clock;
    private final SharedReads<Long, GapFacts> gapReads = new SharedReads<>();

    StatusService(StatusRepository repo, TraceMatrixService matrices, ProjectService projects, Clock clock) {
        this.repo = repo;
        this.matrices = matrices;
        this.projects = projects;
        this.clock = clock;
    }

    /** The scope a request names, each 업무 and 현행 시스템 of the project; 400 otherwise, 404 for no such project. */
    public Scope scope(long projectId, List<Long> bizIds, Long systemId) {
        Set<Long> known = new HashSet<>();
        for (BizView b : projects.biz(projectId)) known.add(b.id());
        Set<Long> biz = new LinkedHashSet<>(bizIds == null ? List.of() : bizIds);
        if (!known.containsAll(biz)) throw invalid("업무를 찾을 수 없습니다.");
        if (systemId != null && projects.systems(projectId).stream().map(SystemView::id).noneMatch(systemId::equals)) {
            throw invalid("현행 시스템을 찾을 수 없습니다.");
        }
        return new Scope(Set.copyOf(biz), systemId);
    }

    public StatusView status(long projectId, Scope scope, int weeks) {
        if (weeks < 1 || weeks > MAX_WEEKS) throw invalid("기간은 1주에서 " + MAX_WEEKS + "주까지입니다.");
        Instant at = clock.instant();
        // The trend's history read goes beside the gap lists' build, most of the time: one after the other, they took the
        // 현황 to 558 ms at p95 in R1's launch day (docs/perf/phase4.md, 리허설).
        CompletableFuture<List<Week>> trend = CompletableFuture.supplyAsync(() -> trend(projectId, scope, weeks, at), BESIDE);
        var statuses = repo.statuses(projectId, scope.bizIds(), scope.systemId());
        Map<GapPlace, Integer> byPlace = new LinkedHashMap<>();
        GapFacts facts = gapFacts(projectId);
        for (GapItem g : facts.items()) {
            if (scope.holds(g.bizId(), g.systemId())) byPlace.merge(new GapPlace(g.gap(), g.bizId(), g.type()), 1, Integer::sum);
        }
        List<GapCount> gaps = byPlace.entrySet().stream().map(e -> new GapCount(e.getKey().gap(), e.getKey().bizId(), e.getKey().type(), e.getValue()))
                .toList();
        Map<Long, Integer> setAside = new LinkedHashMap<>();
        for (GapItem g : facts.notApplicable()) if (scope.holds(g.bizId(), g.systemId())) setAside.merge(g.bizId(), 1, Integer::sum);
        List<NotApplicableCount> notApplicable = setAside.entrySet().stream().map(e -> new NotApplicableCount(e.getKey(), e.getValue())).toList();
        Set<Long> counted = new HashSet<>();
        statuses.forEach(s -> counted.add(s.bizId()));
        gaps.forEach(g -> counted.add(g.bizId()));
        notApplicable.forEach(n -> counted.add(n.bizId()));
        return new StatusView(at, places(projectId, scope, counted), statuses, gaps, GAP_LABELS, notApplicable, joined(trend));
    }

    private static <T> T joined(CompletableFuture<T> read) {
        try {
            return read.join();
        } catch (CompletionException e) {
            if (e.getCause() instanceof RuntimeException r) throw r;
            throw e;
        }
    }

    /** One gap list's items of the type, for a list opened from a 현황 count. */
    public GapIds gapIds(long projectId, Gap gap, ItemType type) {
        projects.biz(projectId); // 404 for no such project
        GapFacts f = gapFacts(projectId);
        return new GapIds(f.at(), gap.label(), f.items().stream().filter(g -> g.gap() == gap && g.type() == type).map(GapItem::id).toList());
    }

    /** The week the day is in, or the last full week before today's (Asia/Seoul) for none. */
    public SeoulWeek week(LocalDate day) {
        return day != null ? SeoulWeek.of(day) : SeoulWeek.of(clock.instant()).minus(1);
    }

    public WeeklyReport weekly(long projectId, SeoulWeek week, Scope scope, int changesShown, int waitingShown) {
        Instant at = clock.instant();
        List<Event> events = new ArrayList<>(repo.events(projectId, week.from(), week.to(), Rows.ALL));
        events.addAll(repo.raises(projectId, week.from(), week.to()));

        Map<Slot, Map<String, Event>> bySlot = new LinkedHashMap<>();
        Map<Kind, Set<String>> keys = new EnumMap<>(Kind.class);
        for (Event e : events) {
            if (!scope.holds(e.bizId(), null)) continue;
            bySlot.computeIfAbsent(new Slot(e.kind(), e.bizId()), s -> new LinkedHashMap<>()).putIfAbsent(e.key(), e);
            keys.computeIfAbsent(e.kind(), k -> new HashSet<>()).add(e.key());
        }
        List<KindCount> counts = new ArrayList<>();
        List<Change> changes = new ArrayList<>();
        Set<Long> counted = new HashSet<>();
        bySlot.forEach((slot, byKey) -> {
            counts.add(new KindCount(slot.kind(), slot.bizId(), byKey.size()));
            counted.add(slot.bizId());
            byKey.values().stream().sorted(Comparator.comparing(Event::at).reversed()).limit(changesShown)
                    .forEach(e -> changes.add(new Change(e.kind(), e.item(), e.bizId(), e.deleted(), e.at(), e.by(), e.detail())));
        });
        Map<Kind, Integer> totals = new EnumMap<>(Kind.class);
        for (Kind k : Kind.values()) totals.put(k, keys.getOrDefault(k, Set.of()).size());

        List<Unrecorded> unrecorded = repo.recordedSince("impact_raise").filter(since -> since.isAfter(week.from()))
                .map(since -> List.of(new Unrecorded(Kind.IMPACT_RAISED, since))).orElse(List.of());
        Waits confirm = repo.confirmWaiting(projectId, scope.bizIds(), waitingShown);
        Waits impacted = repo.impactWaiting(projectId, scope.bizIds(), waitingShown);
        return new WeeklyReport(week.monday(), week.from(), week.to(), at, KIND_LABELS, places(projectId, scope, counted), counts, totals, changes,
                confirm.rows(), impacted.rows(), confirm.total(), impacted.total(), unrecorded);
    }

    /** Created (현업 and BA), submitted, confirmed, per week, the last {@code weeks} weeks to this one. */
    private List<Week> trend(long projectId, Scope scope, int weeks, Instant at) {
        SeoulWeek last = SeoulWeek.of(at);
        SeoulWeek firstWeek = last.minus(weeks - 1);
        Map<LocalDate, Map<Kind, Set<String>>> byWeek = new TreeMap<>();
        for (int i = 0; i < weeks; i++) byWeek.put(firstWeek.monday().plusWeeks(i), new EnumMap<>(Kind.class));
        for (Event e : repo.events(projectId, firstWeek.from(), last.to(), Rows.CREATED_OR_MOVED)) {
            if (!scope.holds(e.bizId(), e.systemId())) continue;
            Kind measure = e.kind() == Kind.CREATED_BA ? Kind.CREATED_BIZ : e.kind();
            byWeek.get(SeoulWeek.of(e.at()).monday()).computeIfAbsent(measure, k -> new HashSet<>()).add(e.key());
        }
        return byWeek.entrySet().stream().map(w -> new Week(w.getKey(), size(w.getValue(), Kind.CREATED_BIZ), size(w.getValue(), Kind.SUBMITTED),
                size(w.getValue(), Kind.CONFIRMED))).toList();
    }

    private static int size(Map<Kind, Set<String>> m, Kind k) {
        return m.getOrDefault(k, Set.of()).size();
    }

    /**
     * The rows: the chosen 업무, or every active one and any other something counts in, in the menu's order; then 업무
     * 없음 when something counts there and no 업무 is chosen.
     */
    private List<Place> places(long projectId, Scope scope, Set<Long> counted) {
        List<Place> out = new ArrayList<>();
        for (BizView b : projects.biz(projectId)) {
            boolean shown = scope.bizIds().isEmpty() ? b.active() || counted.contains(b.id()) : scope.bizIds().contains(b.id());
            if (shown) out.add(new Place(b.id(), b.name()));
        }
        if (scope.bizIds().isEmpty() && counted.contains(null)) out.add(new Place(null, "업무 없음"));
        return out;
    }

    private GapFacts gapFacts(long projectId) {
        return gapReads.get(projectId, () -> {
            TraceMatrixView v = matrices.view(projectId);
            List<GapItem> items = new ArrayList<>();
            for (TraceMatrixView.GapList list : v.gaps()) {
                for (long id : list.ids()) items.add(gapItem(v, list.gap(), id));
            }
            List<GapItem> notApplicable = v.notApplicable().stream().map(n -> gapItem(v, Gap.NEW_WITHOUT_REQ, n.id())).toList();
            return new GapFacts(v.at(), items, notApplicable);
        });
    }

    private static GapItem gapItem(TraceMatrixView v, Gap gap, long id) {
        TraceMatrixView.Item it = v.items().get(id);
        return new GapItem(gap, id, it.type(), it.bizId(), it.systemId());
    }

    private static <E extends Enum<E>> Map<E, String> labels(Class<E> type, java.util.function.Function<E, String> label) {
        Map<E, String> out = new EnumMap<>(type);
        for (E e : type.getEnumConstants()) out.put(e, label.apply(e));
        return java.util.Collections.unmodifiableMap(out);
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FILTER", message);
    }
}
