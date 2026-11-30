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
import java.util.Optional;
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
import req.flow.BuildReader;
import req.matrix.Gap;
import req.matrix.ItemTally;
import req.matrix.TraceMatrixService;
import req.matrix.TraceMatrixView;
import req.meta.ItemType;
import req.analysis.AnalysisService;
import req.baseline.BaselineService;
import req.baseline.BaselineView;
import req.project.BizTree;
import req.project.BizView;
import req.project.ProjectService;
import req.project.SystemView;
import req.template.TemplateService;
import req.status.StatusRepository.Event;
import req.status.StatusRepository.Rows;
import req.status.StatusView.DocCount;
import req.status.StatusView.GapCount;
import req.status.StatusView.GapIds;
import req.status.StatusView.NotApplicableCount;
import req.status.StatusView.Place;
import req.status.StatusView.ReviewCount;
import req.status.StatusView.Then;
import req.status.StatusView.Week;
import req.status.WeeklyReport.Change;
import req.status.WeeklyReport.KindCount;
import req.status.WeeklyReport.Unrecorded;
import req.status.WeeklyReport.Waits;
import tools.jackson.databind.json.JsonMapper;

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
    private static final Map<Gap, String> GAP_RULES = labels(Gap.class, Gap::rule);
    private static final Map<Kind, String> KIND_LABELS = labels(Kind.class, Kind::label);
    private static final Scope ALL = new Scope(Set.of(), null);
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

    /** {@code notApplicable}: the 해당 없음 items of each gap list, placed as its items are. */
    private record GapFacts(Instant at, List<GapItem> items, List<GapItem> notApplicable, List<ItemTally> tally) {}

    private record GapPlace(Gap gap, Long bizId, ItemType type) {}

    private record DocPlace(Long bizId, ItemType type) {
        static final Comparator<DocPlace> ORDER = Comparator.comparing(DocPlace::type)
                .thenComparing(DocPlace::bizId, Comparator.nullsLast(Comparator.naturalOrder()));
    }

    /** What the 주간 보고 counts in one cell: a kind in one 업무. */
    private record Slot(Kind kind, Long bizId) {}

    private final StatusRepository repo;
    private final BuildReader builds;
    private final TraceMatrixService matrices;
    private final ProjectService projects;
    private final TemplateService templates;
    private final AnalysisService analysis;
    private final BaselineService baselines;
    private final JsonMapper json;
    private final Clock clock;
    private final SharedReads<Long, GapFacts> gapReads = new SharedReads<>();

    StatusService(StatusRepository repo, TraceMatrixService matrices, ProjectService projects, TemplateService templates, AnalysisService analysis,
            BaselineService baselines, BuildReader builds, JsonMapper json, Clock clock) {
        this.repo = repo;
        this.builds = builds;
        this.matrices = matrices;
        this.projects = projects;
        this.templates = templates;
        this.analysis = analysis;
        this.baselines = baselines;
        this.json = json;
        this.clock = clock;
    }

    /** The 비교 기준 a request names, as of today in Seoul; null for none, 400 for one that cannot be. */
    public ComparePoint comparePoint(String compare) {
        return ComparePoint.parse(compare, LocalDate.ofInstant(clock.instant(), SeoulWeek.SEOUL));
    }

    /**
     * The scope a request names, each 업무 and 현행 시스템 of the project; 400 otherwise, 404 for no such project. An 업무
     * named holds the 업무 under it too.
     */
    public Scope scope(long projectId, List<Long> bizIds, Long systemId) {
        List<BizView> all = projects.biz(projectId);
        Set<Long> known = new HashSet<>();
        for (BizView b : all) known.add(b.id());
        Set<Long> biz = new LinkedHashSet<>(bizIds == null ? List.of() : bizIds);
        if (!known.containsAll(biz)) throw invalid("업무를 찾을 수 없습니다.");
        if (systemId != null && projects.systems(projectId).stream().map(SystemView::id).noneMatch(systemId::equals)) {
            throw invalid("현행 시스템을 찾을 수 없습니다.");
        }
        return new Scope(Set.copyOf(BizTree.of(all).withDescendants(biz)), systemId);
    }

    public StatusView status(long projectId, Scope scope, int weeks) {
        return status(projectId, scope, weeks, null);
    }

    /** {@code point}: the record to set beside now; null for none. 404 for a 기준선 of another project. */
    public StatusView status(long projectId, Scope scope, int weeks, ComparePoint point) {
        if (weeks < 1 || weeks > MAX_WEEKS) throw invalid("기간은 1주에서 " + MAX_WEEKS + "주까지입니다.");
        Then then = point == null ? null : then(projectId, scope, point);
        Instant at = clock.instant();
        // The trend's history read goes beside the gap lists' build, most of the time: one after the other, they took the
        // 현황 to 558 ms at p95 on the launch day of R1's 출시 시험 (docs/perf/phase4.md).
        CompletableFuture<List<Week>> trend = CompletableFuture.supplyAsync(() -> trend(projectId, scope, weeks, at), BESIDE);
        StatusNumbers n = numbers(projectId, scope, gapFacts(projectId));
        List<BuildReader.BuildCount> built = builds.byBiz(projectId, scope.bizIds(), scope.systemId()); // now only: no record keeps it
        Set<Long> counted = new HashSet<>();
        n.statuses().forEach(s -> counted.add(s.bizId()));
        n.gaps().forEach(g -> counted.add(g.bizId()));
        n.notApplicable().forEach(c -> counted.add(c.bizId()));
        n.documents().forEach(d -> counted.add(d.bizId()));
        n.reviews().forEach(r -> counted.add(r.bizId()));
        if (then != null && then.numbers() != null) {
            then.numbers().statuses().forEach(s -> counted.add(s.bizId()));
            then.numbers().documents().forEach(d -> counted.add(d.bizId()));
        }
        List<Place> places = places(projectId, scope, counted);
        Map<Long, String> names = new HashMap<>();
        for (Place b : places) if (b.id() != null) names.put(b.id(), b.name());
        List<TemplateService.RequiredRule> rules = templates.requiredRules(projectId);
        return new StatusView(at, places, n.statuses(), n.gaps(), n.notApplicable(), n.documents(), n.reviews(), built, GAP_LABELS, GAP_RULES,
                rules, StatusRules.sentences(rules, names), joined(trend), repo.recordedSince(projectId).orElse(null), then);
    }

    /**
     * What the record of the point kept of the scope's 업무. The record counts per 업무 only, so a 현행 시스템 chosen leaves
     * nothing to set beside now; so does a point with no record.
     */
    private Then then(long projectId, Scope scope, ComparePoint point) {
        String label;
        LocalDate day;
        Long baselineId = null;
        List<Long> biz = null;
        Optional<StatusRepository.Kept> kept;
        switch (point) {
            case ComparePoint.Day d -> {
                label = d.lastWeek() ? "지난주" : d.day().toString();
                day = d.day();
                kept = repo.night(projectId, d.day());
            }
            case ComparePoint.Baseline b -> {
                BaselineView view = baselines.find(projectId, b.id());
                label = view.name();
                day = LocalDate.ofInstant(view.createdAt(), SeoulWeek.SEOUL);
                baselineId = view.id();
                if (view.biz() != null) biz = view.biz().stream().map(BaselineView.BizRef::id).toList();
                kept = repo.ofBaseline(view.id());
            }
        }
        Instant takenAt = kept.map(StatusRepository.Kept::takenAt).orElse(null);
        if (kept.isEmpty()) {
            return new Then(label, day, baselineId, null, biz, null, baselineId == null ? "그날의 기록이 없습니다." : "이 기준선에는 현황 기록이 없습니다.");
        }
        if (scope.systemId() != null) return new Then(label, day, baselineId, takenAt, biz, null, "기록은 업무별로만 남아 현행 시스템을 고르면 비교할 수 없습니다.");
        StatusNumbers numbers = json.readValue(kept.get().numbers(), StatusNumbers.class).within(scope.bizIds());
        return new Then(label, day, baselineId, takenAt, biz, numbers, null);
    }

    /**
     * These 업무's numbers (empty: every 업무's) as they are now, read on the caller's transaction (a 기준선's snapshot, when
     * it is one) and never shared with a read another request started.
     */
    public StatusNumbers numbers(long projectId, Set<Long> bizIds) {
        return numbers(projectId, bizIds.isEmpty() ? ALL : new Scope(bizIds, null), facts(projectId));
    }

    private StatusNumbers numbers(long projectId, Scope scope, GapFacts facts) {
        var statuses = repo.statuses(projectId, scope.bizIds(), scope.systemId());
        Map<GapPlace, Integer> byPlace = new LinkedHashMap<>();
        for (GapItem g : facts.items()) {
            if (scope.holds(g.bizId(), g.systemId())) byPlace.merge(new GapPlace(g.gap(), g.bizId(), g.type()), 1, Integer::sum);
        }
        List<GapCount> gaps = byPlace.entrySet().stream().map(e -> new GapCount(e.getKey().gap(), e.getKey().bizId(), e.getKey().type(), e.getValue()))
                .toList();
        Map<GapPlace, Integer> setAside = new LinkedHashMap<>();
        for (GapItem g : facts.notApplicable()) {
            if (scope.holds(g.bizId(), g.systemId())) setAside.merge(new GapPlace(g.gap(), g.bizId(), null), 1, Integer::sum);
        }
        List<NotApplicableCount> notApplicable = setAside.entrySet().stream()
                .map(e -> new NotApplicableCount(e.getKey().gap(), e.getKey().bizId(), e.getValue())).toList();
        Map<DocPlace, int[]> byType = new TreeMap<>(DocPlace.ORDER);
        for (ItemTally t : facts.tally()) {
            if (!scope.holds(t.bizId(), t.systemId())) continue;
            int[] c = byType.computeIfAbsent(new DocPlace(t.bizId(), t.type()), k -> new int[5]);
            c[0] += t.items();
            c[1] += t.undocumented();
            c[2] += t.added();
            c[3] += t.changed();
            c[4] += t.kept();
        }
        List<DocCount> documents = byType.entrySet().stream()
                .map(e -> new DocCount(e.getKey().bizId(), e.getKey().type(), e.getValue()[0], e.getValue()[1], e.getValue()[2], e.getValue()[3],
                        e.getValue()[4]))
                .toList();
        Map<DocPlace, int[]> byReview = new TreeMap<>(DocPlace.ORDER);
        for (AnalysisService.Reviewed r : analysis.reviewCounts(projectId)) {
            if (!scope.holds(r.bizId(), r.systemId())) continue;
            int[] c = byReview.computeIfAbsent(new DocPlace(r.bizId(), r.type()), k -> new int[2]);
            c[0] += r.items();
            c[1] += r.reviewed();
        }
        List<ReviewCount> reviews = byReview.entrySet().stream()
                .map(e -> new ReviewCount(e.getKey().bizId(), e.getKey().type(), e.getValue()[0], e.getValue()[1])).toList();
        return new StatusNumbers(statuses, gaps, notApplicable, documents, reviews);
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
        List<StatusView.BizKeys> required = gap != Gap.UNDOCUMENTED ? List.of()
                : templates.required(projectId).stream().filter(r -> r.type() == type).map(r -> new StatusView.BizKeys(r.bizId(), r.keys())).toList();
        return new GapIds(f.at(), gap.label(), f.items().stream().filter(g -> g.gap() == gap && g.type() == type).map(GapItem::id).toList(),
                required);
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

        List<Unrecorded> unrecorded = repo.recordedSince("impact_raise").filter(since -> since.isAfter(week.from()) && since.isBefore(week.to()))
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
        return gapReads.get(projectId, () -> facts(projectId));
    }

    private GapFacts facts(long projectId) {
        TraceMatrixService.Read r = matrices.read(projectId);
        TraceMatrixView v = r.view();
        List<GapItem> items = new ArrayList<>();
        for (TraceMatrixView.GapList list : v.gaps()) {
            for (long id : list.ids()) items.add(gapItem(v, list.gap(), id));
        }
        List<GapItem> notApplicable = v.notApplicable().stream().map(n -> gapItem(v, n.gap(), n.id())).toList();
        return new GapFacts(v.at(), items, notApplicable, r.tally());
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
