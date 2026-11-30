package req.baseline;

import java.time.Clock;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import req.auth.Capability;
import req.auth.UserPrincipal;
import req.baseline.BaselineDiff.ChildChange;
import req.baseline.BaselineDiff.DiffState;
import req.baseline.BaselineDiff.LinkChange;
import req.baseline.BaselineLabels.FrozenNames;
import req.baseline.BaselineLabels.FrozenTemplate;
import req.baseline.BaselineRepository.DocSide;
import req.baseline.BaselineRepository.ItemLink;
import req.baseline.BaselineRepository.ItemPair;
import req.baseline.BaselineRepository.UserField;
import req.baseline.ListChanges.Mark;
import req.common.ApiException;
import req.doc.YProtocol;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.link.LinkView;
import req.meta.FieldType;
import req.meta.ItemType;
import req.project.BizTree;
import req.project.ProjectCreatedEvent;
import req.project.ProjectRepository;
import req.template.FieldDef;
import req.template.ResolvedTemplate;
import req.template.RichText;
import req.template.TemplateRepository;

/**
 * 기준선 (P7): a named, frozen copy of a project's live items, links and documents, readable later whatever is renamed or
 * removed since. Several may exist, each standing for a 단계 of the project's list. Who takes one, deletes one and keeps
 * the list is a {@link Capability} each. Nothing ever changes a baseline in between.
 */
@Service
public class BaselineService {

    static final int MAX_NAME = 100;
    private static final Logger log = LoggerFactory.getLogger(BaselineService.class);

    private final BaselineRepository repo;
    private final TemplateRepository templates;
    private final ProjectRepository projects;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    BaselineService(BaselineRepository repo, TemplateRepository templates, ProjectRepository projects, ApplicationEventPublisher events, Clock clock) {
        this.repo = repo;
        this.templates = templates;
        this.projects = projects;
        this.events = events;
        this.clock = clock;
    }

    /**
     * {@link Capability#TAKE_BASELINE}. One REPEATABLE READ transaction copies the live items, then the links between
     * them, then keeps their documents, then reads the names and templates they need, all from the snapshot its first read took: an edit or a
     * document's update that commits meanwhile is wholly left out. No item or document is locked, so editors never wait
     * for it. {@code stageId} null: the project's first 단계. {@code bizIds}: the 업무 it keeps (F47), null for every 업무;
     * it then keeps only their items and documents, and every link with an end among those items (F1), the other end by
     * its label. Its {@link BaselineCreatedEvent} goes
     * out before the commit, so the 현황's record of the moment reads the same snapshot.
     */
    @Transactional(isolation = Isolation.REPEATABLE_READ)
    public BaselineView create(UserPrincipal u, long projectId, String name, Long stageId, List<Long> bizIds) {
        u.require(Capability.TAKE_BASELINE);
        String n = name == null ? "" : name.strip();
        if (n.isEmpty() || n.length() > MAX_NAME) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_NAME", "기준선 이름은 1~" + MAX_NAME + "자로 입력하세요.");
        }
        if (!repo.projectExists(projectId)) throw notFound("프로젝트를 찾을 수 없습니다.");
        List<BaselineStage> stages = repo.stages(projectId);
        long stage = stages.stream().filter(s -> stageId == null || s.id() == stageId).findFirst()
                .orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "INVALID_STAGE", "이 프로젝트의 단계를 고르세요.")).id();
        List<Long> biz = bizIds == null ? null : List.copyOf(new LinkedHashSet<>(bizIds));
        if (biz != null && biz.isEmpty()) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BIZ", "기준선에 담을 업무를 하나 이상 고르세요.");
        if (biz != null && repo.bizOf(projectId, biz).size() != biz.size()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BIZ", "이 프로젝트의 업무를 고르세요.");
        }
        BizTree tree = projects.bizTree(projectId);
        if (biz != null) biz = List.copyOf(tree.withDescendants(biz)); // an 업무's baseline keeps the 업무 under it
        long id;
        var at = clock.instant();
        try {
            id = repo.insert(projectId, n, stage, biz, u.id(), at);
        } catch (DuplicateKeyException e) {
            throw new ApiException(HttpStatus.CONFLICT, "DUPLICATE_NAME", "같은 이름의 기준선이 있습니다: " + n);
        }
        long t0 = System.nanoTime();
        int items = repo.copyItems(id, projectId, biz);
        repo.analyze("baseline_item");
        long t1 = System.nanoTime();
        int links = repo.copyLinks(id, projectId) + (biz == null ? 0 : repo.copyCrossingLinks(id));
        repo.analyze("baseline_link");
        long t2 = System.nanoTime();
        int documents = repo.copyDocuments(id);
        repo.copyDocumentUpdates(id);
        long t3 = System.nanoTime();
        Map<ItemType, FrozenTemplate> frozen = freezeTemplates(projectId);
        List<UserField> userFields = new ArrayList<>();
        frozen.forEach((type, t) -> t.fields().stream().filter(f -> f.type() == FieldType.USER).forEach(f -> userFields.add(new UserField(type, f.key()))));
        var names = new FrozenNames(repo.bizNames(projectId), repo.systemNames(projectId), repo.userNames(id, userFields));
        repo.finish(id, items, links, documents, new BaselineLabels(names, frozen, tree.parents()));
        events.publishEvent(new BaselineCreatedEvent(projectId, id, at, biz));
        log.info("baseline {} of project {}: items {} ms ({} rows), links {} ms ({} rows), documents {} ms ({}), labels {} ms", id, projectId,
                ms(t0, t1), items, ms(t1, t2), links, ms(t2, t3), documents, ms(t3, System.nanoTime()));
        return repo.find(projectId, id).orElseThrow();
    }

    /**
     * Those of the items whose design is confirmed: a 기준선 of 설계 확정, or of a 단계 after it, keeps them. A link changed on
     * one is a change of the confirmed design (req.link.LinkService). On the caller's transaction.
     */
    public Set<Long> designConfirmed(long projectId, Collection<Long> itemIds) {
        return new HashSet<>(repo.keptSince(projectId, BaselineChanges.BUILT_AGAINST, itemIds));
    }

    // ---- 단계

    static final List<String> DEFAULT_STAGES = List.of("현행 확정", "설계 확정", "개발 착수");
    static final int MAX_STAGE_NAME = 40;
    static final int MAX_STAGES = 20;

    @EventListener
    public void onProjectCreated(ProjectCreatedEvent e) {
        repo.addStages(e.projectId(), DEFAULT_STAGES);
    }

    /** In order, each with how many baselines stand for it. */
    @Transactional(readOnly = true)
    public List<BaselineStage> stages(long projectId) {
        return repo.stages(projectId);
    }

    /** {@link Capability#PROJECT_SETTINGS}. At the end of the list. */
    @Transactional
    public BaselineStage addStage(UserPrincipal u, long projectId, String name) {
        u.require(Capability.PROJECT_SETTINGS);
        String n = stageName(name);
        if (!repo.projectExists(projectId)) throw notFound("프로젝트를 찾을 수 없습니다.");
        if (repo.stages(projectId).size() >= MAX_STAGES) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "TOO_MANY_STAGES", "단계는 " + MAX_STAGES + "개까지 둘 수 있습니다.");
        }
        long id;
        try {
            id = repo.insertStage(projectId, n);
        } catch (DuplicateKeyException e) {
            throw duplicateStage(n);
        }
        return stage(projectId, id);
    }

    /** {@link Capability#PROJECT_SETTINGS}. The baselines that stand for it show the new name. */
    @Transactional
    public BaselineStage renameStage(UserPrincipal u, long projectId, long stageId, String name) {
        u.require(Capability.PROJECT_SETTINGS);
        String n = stageName(name);
        try {
            if (!repo.renameStage(projectId, stageId, n)) throw notFound("단계를 찾을 수 없습니다.");
        } catch (DuplicateKeyException e) {
            throw duplicateStage(n);
        }
        return stage(projectId, stageId);
    }

    /** {@link Capability#PROJECT_SETTINGS}. Only one no baseline stands for. */
    @Transactional
    public void deleteStage(UserPrincipal u, long projectId, long stageId) {
        u.require(Capability.PROJECT_SETTINGS);
        BaselineStage s = stage(projectId, stageId);
        if (!repo.deleteUnusedStage(projectId, stageId)) {
            throw new ApiException(HttpStatus.CONFLICT, "STAGE_IN_USE", "이 단계의 기준선이 " + s.baselines() + "개 있어 지울 수 없습니다.");
        }
    }

    private BaselineStage stage(long projectId, long stageId) {
        return repo.stages(projectId).stream().filter(s -> s.id() == stageId).findFirst().orElseThrow(() -> notFound("단계를 찾을 수 없습니다."));
    }

    private static String stageName(String name) {
        String n = name == null ? "" : name.strip();
        if (n.isEmpty() || n.length() > MAX_STAGE_NAME) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_NAME", "단계 이름은 1~" + MAX_STAGE_NAME + "자로 입력하세요.");
        }
        return n;
    }

    private static ApiException duplicateStage(String name) {
        return new ApiException(HttpStatus.CONFLICT, "DUPLICATE_NAME", "같은 이름의 단계가 있습니다: " + name);
    }

    private static String ms(long from, long to) {
        return String.format("%.1f", (to - from) / 1e6);
    }

    private Map<ItemType, FrozenTemplate> freezeTemplates(long projectId) {
        Map<ItemType, Map<Long, Set<String>>> hidden = new EnumMap<>(ItemType.class);
        for (var h : templates.hiddenFields(projectId)) {
            hidden.computeIfAbsent(h.type(), k -> new HashMap<>()).computeIfAbsent(h.bizId(), k -> new TreeSet<>()).add(h.key());
        }
        Map<ItemType, FrozenTemplate> out = new EnumMap<>(ItemType.class);
        for (ItemType type : ItemType.values()) {
            templates.template(projectId, type, false).ifPresent(t -> out.put(type, new FrozenTemplate(t.version(), t.statuses(),
                    templates.liveFields(t.id()).stream().map(f -> new FieldDef(f.key(), f.label(), f.type(), f.options(), f.required(), f.bizId()))
                            .toList(),
                    hidden.getOrDefault(type, Map.of()))));
        }
        return out;
    }

    /** Newest first. */
    @Transactional(readOnly = true)
    public List<BaselineView> list(long projectId) {
        return repo.list(projectId);
    }

    /** {@link Capability#DELETE_BASELINE}. The copy goes with it. */
    @Transactional
    public void delete(UserPrincipal u, long projectId, long baselineId) {
        u.require(Capability.DELETE_BASELINE);
        find(projectId, baselineId);
        repo.delete(baselineId);
    }

    /** {@code parent}: only that item's children (a kept 화면's IO 항목, for its drawing). */
    @Transactional(readOnly = true)
    public BaselineList items(long projectId, long baselineId, ItemType type, Long parent) {
        BaselineView view = find(projectId, baselineId);
        BaselineLabels labels = labels(projectId, baselineId);
        List<ItemDto> items = parent == null ? repo.items(baselineId, type) : repo.children(baselineId, type, parent);
        List<LinkView> links = repo.links(baselineId, type);
        var ends = LinkView.ends(links);
        return new BaselineList(view, items, links, repo.labels(baselineId, ends), repo.outside(baselineId, ends),
                repo.labels(baselineId, refIds(items, labels.templates().get(type))), labels.names());
    }

    @Transactional(readOnly = true)
    public ResolvedTemplate template(long projectId, long baselineId, ItemType type, Long bizId) {
        BaselineLabels labels = labels(projectId, baselineId);
        FrozenTemplate t = labels.templates().get(type);
        if (t == null) throw notFound("기준선에 이 목록의 템플릿이 없습니다.");
        return t.resolve(type, labels.lineage(bizId));
    }

    /** The frozen names and templates of a baseline of the project; 404 for another project's. */
    @Transactional(readOnly = true)
    public BaselineLabels labels(long projectId, long baselineId) {
        return repo.labels(projectId, baselineId).orElseThrow(BaselineService::baselineNotFound);
    }

    /** 기준선 비교: 404 when the baseline and the item are in different projects, or the item is in neither the copy nor live. */
    @Transactional(readOnly = true)
    public BaselineDiff diff(long itemId, long baselineId) {
        long projectId = repo.projectOf(baselineId).orElseThrow(BaselineService::baselineNotFound);
        if (!repo.itemProject(itemId).map(p -> p == projectId).orElse(false)) throw notFound("항목을 찾을 수 없습니다.");
        BaselineView view = find(projectId, baselineId);
        BaselineLabels labels = labels(projectId, baselineId);
        ItemDto before = repo.item(baselineId, itemId).orElse(null);
        ItemDto after = repo.liveItem(itemId).orElse(null);
        if (before == null && after == null) throw notFound("기준선에도 지금 목록에도 없는 항목입니다.");
        boolean both = before != null && after != null;
        List<String> changed = both ? changed(before, after) : List.of();
        ItemDto shown = before != null ? before : after;
        DocumentDiff document = DocumentDiff.of(shown.type(), before == null ? null : repo.keptDocument(baselineId, itemId).orElse(null),
                after == null ? null : repo.liveDocument(itemId).orElse(null));
        List<ChildChange> children = both ? children(projectId, itemId, baselineId) : List.of();
        List<LinkChange> links = both ? links(view, itemId) : List.of();
        DiffState state = before == null && !view.covers(after.bizId()) ? DiffState.OUTSIDE
                : before == null ? DiffState.ADDED_SINCE
                : after == null ? DiffState.REMOVED_SINCE
                : changed.isEmpty() && (document == null || !document.changed()) && children.isEmpty() && links.isEmpty() ? DiffState.SAME
                : DiffState.CHANGED;
        FrozenTemplate t = labels.templates().get(shown.type());
        List<ItemLabel> refs = before == null ? List.of() : repo.labels(baselineId, refIds(List.of(before), t));
        ItemType childType = shown.type().child();
        FrozenTemplate ct = childType == null ? null : labels.templates().get(childType);
        List<Long> lineage = labels.lineage(shown.bizId());
        return new BaselineDiff(view, state, before, after, changed, t == null ? null : t.resolve(shown.type(), lineage), labels.names(), refs,
                document, ct == null ? null : ct.resolve(childType, lineage), children, links);
    }

    /**
     * The live items a page shows against the baseline (the 개발 명세's): each one added, changed or 기준선 밖 since, as
     * 기준선 비교 compares one item, and the child rows of each of {@code children}' parents the baseline kept that are gone.
     * A child's 업무 is its parent's. Runs in the caller's transaction, so it reads the page's snapshot.
     */
    @Transactional(readOnly = true)
    public ShownChanges shown(long projectId, long baselineId, Collection<ItemDto> items, Map<Long, List<ItemDto>> children) {
        BaselineView view = find(projectId, baselineId);
        Map<Long, ItemDto> live = new LinkedHashMap<>();
        Map<Long, Long> bizOf = new HashMap<>();
        for (ItemDto it : items) {
            live.put(it.id(), it);
            bizOf.put(it.id(), it.bizId());
        }
        children.forEach((parent, rows) -> rows.forEach(r -> {
            live.put(r.id(), r);
            bizOf.put(r.id(), live.containsKey(parent) ? live.get(parent).bizId() : r.bizId());
        }));
        Map<Long, ItemDto> kept = repo.keptItems(baselineId, live.keySet());
        Map<Long, DocSide> keptDocs = repo.keptDocuments(baselineId, live.keySet());
        Map<Long, DocSide> liveDocs = repo.liveDocuments(live.keySet());
        Map<Long, ShownChanges.Shown> out = new LinkedHashMap<>();
        for (ItemDto now : live.values()) {
            ItemDto then = kept.get(now.id());
            if (then == null) {
                out.put(now.id(), new ShownChanges.Shown(view.covers(bizOf.get(now.id())) ? Mark.ADDED : Mark.OUTSIDE, List.of(), null, false));
                continue;
            }
            List<String> cells = changed(then, now);
            DocumentDiff doc = DocumentDiff.of(now.type(), keptDocs.get(now.id()), liveDocs.get(now.id()));
            boolean document = doc != null && (doc.changed() || doc.before() != doc.after());
            if (!cells.isEmpty() || document) out.put(now.id(), new ShownChanges.Shown(Mark.CHANGED, cells, then, document));
        }
        Map<Long, List<ItemLabel>> gone = new LinkedHashMap<>();
        for (ItemDto c : repo.keptChildren(baselineId, children.keySet())) {
            if (!live.containsKey(c.id())) gone.computeIfAbsent(c.parentId(), k -> new ArrayList<>()).add(new ItemLabel(c.id(), c.type(), c.code(), c.name()));
        }
        return new ShownChanges(view, out, gone);
    }

    /** The item's child rows added, removed or changed since the baseline, in list order; a rich text only restyled is no change. */
    private List<ChildChange> children(long projectId, long itemId, long baselineId) {
        List<ChildChange> out = new ArrayList<>();
        for (ItemPair p : repo.differingChildren(projectId, itemId, baselineId)) {
            if (p.older() == null) out.add(new ChildChange(p.newer().id(), Mark.ADDED, null, p.newer(), List.of()));
            else if (p.newer() == null) out.add(new ChildChange(p.older().id(), Mark.REMOVED, p.older(), null, List.of()));
            else {
                List<String> cells = changed(p.older(), p.newer());
                if (!cells.isEmpty()) out.add(new ChildChange(p.older().id(), Mark.CHANGED, p.older(), p.newer(), cells));
            }
        }
        return out;
    }

    /**
     * The links the item gained or lost since the baseline, in link id order. The baseline kept every link of an item it
     * kept, whatever 업무 the other end is of.
     */
    private List<LinkChange> links(BaselineView baseline, long itemId) {
        Map<Long, ItemLink> kept = new LinkedHashMap<>();
        for (ItemLink l : repo.keptLinks(baseline.id(), itemId)) kept.put(l.id(), l);
        List<LinkChange> out = new ArrayList<>();
        for (ItemLink l : repo.liveLinks(itemId, baseline)) {
            if (kept.remove(l.id()) == null) out.add(new LinkChange(l.id(), Mark.ADDED, l.type(), l.outgoing(), l.other(), l.outside(), true));
        }
        for (ItemLink l : kept.values()) out.add(new LinkChange(l.id(), Mark.REMOVED, l.type(), l.outgoing(), l.other(), l.outside(), l.live()));
        out.sort(Comparator.comparingLong(LinkChange::id));
        return out;
    }

    /**
     * The item's document as the baseline kept it: the updates to apply in order (req.doc.YProtocol#updates), its
     * drawing in them. 404 when the baseline is another project's or kept no document of the item, saying so when it never
     * covered the item's 업무.
     */
    @Transactional(readOnly = true)
    public byte[] documentState(long projectId, long baselineId, long itemId) {
        BaselineView view = find(projectId, baselineId);
        List<byte[]> updates = repo.documentState(baselineId, itemId);
        if (updates.isEmpty()) {
            boolean outside = repo.item(baselineId, itemId).isEmpty() && repo.liveItem(itemId).map(i -> !view.covers(i.bizId())).orElse(false);
            throw notFound(outside ? "이 기준선은 이 항목의 업무를 담지 않았습니다." : "기준선에 이 항목의 문서가 없습니다.");
        }
        return YProtocol.updates(updates);
    }

    /** The cell addresses whose values differ, core cells first. */
    static List<String> changed(ItemDto a, ItemDto b) {
        List<String> out = new ArrayList<>();
        if (!Objects.equals(a.code(), b.code())) out.add("code");
        if (!Objects.equals(a.name(), b.name())) out.add("name");
        if (!Objects.equals(a.bizId(), b.bizId())) out.add("biz");
        if (!Objects.equals(a.systemId(), b.systemId())) out.add("system");
        if (!Objects.equals(a.origin(), b.origin())) out.add("origin");
        if (!Objects.equals(a.ownerId(), b.ownerId())) out.add("owner");
        if (!Objects.equals(a.status(), b.status())) out.add("status");
        Set<String> keys = new TreeSet<>(a.fields().keySet());
        keys.addAll(b.fields().keySet());
        for (String k : keys) if (!same(a.fields().get(k), b.fields().get(k))) out.add("fields." + k);
        return out;
    }

    /** A rich text by its text, so a body only restyled is the same; anything else as stored. */
    private static boolean same(Object a, Object b) {
        if (a instanceof Map || b instanceof Map) return Objects.equals(RichText.textOf(a), RichText.textOf(b));
        return Objects.equals(a, b);
    }

    /** The items the cells point to by id: a child's parent, and the values of the template's ITEM_REF fields. */
    private static Set<Long> refIds(List<ItemDto> items, FrozenTemplate t) {
        List<String> keys = t == null ? List.of() : t.fields().stream().filter(f -> f.type() == FieldType.ITEM_REF).map(FieldDef::key).toList();
        Set<Long> ids = new LinkedHashSet<>();
        for (ItemDto it : items) {
            if (it.parentId() != null) ids.add(it.parentId());
            for (String k : keys) if (it.fields().get(k) instanceof Number n) ids.add(n.longValue());
        }
        return ids;
    }

    /** 404 for a baseline of another project. */
    @Transactional(readOnly = true)
    public BaselineView find(long projectId, long baselineId) {
        return repo.find(projectId, baselineId).orElseThrow(BaselineService::baselineNotFound);
    }

    private static ApiException baselineNotFound() {
        return notFound("기준선을 찾을 수 없습니다.");
    }

    private static ApiException notFound(String message) {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
    }
}
