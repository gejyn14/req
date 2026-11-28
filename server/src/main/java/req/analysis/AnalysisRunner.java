package req.analysis;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadLocalRandom;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.analysis.AnalysisChangedEvent.Mark;
import req.analysis.AnalysisPlan.Planned;
import req.analysis.AnalysisPlan.PlannedChild;
import req.analysis.AnalysisRepository.Prov;
import req.analysis.AnalysisRules.Act;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.doc.DocImports;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.item.Rejection;
import req.link.LinkCells;
import req.meta.ItemType;
import tools.jackson.databind.json.JsonMapper;

/**
 * Writes a checked 현행 분석 file in the background, one run at a time for the whole server, so everyone else's lists,
 * documents and bell keep their pace. Four passes: the items and their child rows, then the links (they may name items
 * the file makes), then the documents (their chips too), then what the file no longer has. Each pass goes in small
 * transactions, each of which writes its part whole and moves {@code done} on: a run stopped part way (an error, a
 * restart) is FAILED with what it did, and goes on from {@code done} when resumed. A part written twice is the same as
 * once (the rerun rules), so nothing is written half and nothing twice. A run removes nothing: what an earlier run made
 * and this file no longer has waits as a 삭제 제안 for the BA (the user's ruling of 2026-11-28).
 */
@Service
class AnalysisRunner {

    private static final Logger log = LoggerFactory.getLogger(AnalysisRunner.class);
    private static final JsonMapper JSON = JsonMapper.shared();
    /** Rows (items and child rows) one transaction of the first pass writes at most: about a quarter second of locks. */
    static final int CHUNK_ROWS = 300;
    static final int LINK_CHUNK = 100;
    /** The {@code seen} key of an item the analysis last found gone: that run's label. */
    static final String ABSENT = "absent";
    /** The proposal of an item or child row the file no longer has: {@code {"run": label}}. */
    static final String DELETE = "delete";
    private static final Pattern ITEM_LINK = Pattern.compile("\\]\\(item:([^/)\\s]+)/([^)\\s]+)\\)");

    private final AnalysisRepository repo;
    private final ItemService items;
    private final LinkCells linkCells;
    private final DocImports docs;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final TransactionTemplate tx;
    private final ExecutorService pool = Executors.newSingleThreadExecutor(Thread.ofVirtual().name("analysis-run").factory());

    AnalysisRunner(AnalysisRepository repo, ItemService items, LinkCells linkCells, DocImports docs, ApplicationEventPublisher events, Clock clock,
            PlatformTransactionManager txManager) {
        this.repo = repo;
        this.items = items;
        this.linkCells = linkCells;
        this.docs = docs;
        this.events = events;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    /** Queues the run; it writes as {@code u}, who started or resumed it. */
    void submit(long runId, UserPrincipal u) {
        pool.submit(() -> run(runId, u));
    }

    /** What a run did, kept with its progress so a resumed run counts on. */
    static final class Summary {
        public int created;
        public int updated;
        public int proposed;
        public int unchanged;
        public int links;
        public int documents;
        public int versions;
        /** 삭제 제안 made: items, child rows and links an earlier run made that the file no longer has. */
        public int deletions;
        public List<String> warnings = new ArrayList<>();

        void warn(String w) {
            if (warnings.size() < 200) warnings.add(w);
        }
    }

    void run(long runId, UserPrincipal u) {
        Boolean started = tx.execute(s -> repo.start(runId));
        if (!Boolean.TRUE.equals(started)) return;
        AnalysisRepository.Run r = repo.run(runId).orElseThrow();
        try {
            AnalysisPlan plan = decode(repo.payload(runId).orElseThrow(() -> new IllegalStateException("the run has no file")));
            Summary sum = r.summary() == null ? new Summary() : JSON.readValue(r.summary(), Summary.class);
            new Pass(runId, r.projectId(), u, plan, sum, r.done()).run();
            tx.executeWithoutResult(s -> repo.finish(runId, JSON.writeValueAsString(sum), clock.instant()));
        } catch (RuntimeException | Error e) {
            log.error("현행 분석 run {} stopped", runId, e);
            String why = e instanceof ApiException a ? a.getMessage() : e.getClass().getSimpleName() + (e.getMessage() == null ? "" : ": " + e.getMessage());
            tx.executeWithoutResult(s -> repo.fail(runId, why.length() > 500 ? why.substring(0, 500) : why, clock.instant()));
        }
    }

    static AnalysisPlan decode(byte[] gz) {
        try (GZIPInputStream in = new GZIPInputStream(new ByteArrayInputStream(gz))) {
            return JSON.readValue(in.readAllBytes(), AnalysisPlan.class);
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    static String cause(long runId, String label) {
        return "ANALYSIS:" + runId + ":" + label;
    }

    /** One run's passes. {@code from}: units done before (a resumed run), skipped. */
    private final class Pass {
        final long runId;
        final long projectId;
        final UserPrincipal u;
        final AnalysisPlan plan;
        final Summary sum;
        final int from;
        final String cause;
        final List<Planned> linked;
        final List<Planned> documented;
        final int total;
        int done;

        Pass(long runId, long projectId, UserPrincipal u, AnalysisPlan plan, Summary sum, int from) {
            this.runId = runId;
            this.projectId = projectId;
            this.u = u;
            this.plan = plan;
            this.sum = sum;
            this.from = from;
            this.cause = cause(runId, plan.label());
            this.linked = plan.items().stream().filter(p -> !p.links().isEmpty()).toList();
            this.documented = plan.items().stream().filter(p -> p.doc() != null).toList();
            this.total = plan.items().size() + linked.size() + documented.size() + 1;
        }

        void run() {
            List<Planned> all = plan.items();
            int at = 0;
            while (at < all.size()) {
                int end = at;
                int rows = 0;
                while (end < all.size() && (end == at || rows + 1 + all.get(end).children().size() <= CHUNK_ROWS)) {
                    rows += 1 + all.get(end).children().size();
                    end++;
                }
                if (end > from) {
                    List<Planned> chunk = all.subList(Math.max(at, from), end);
                    int upTo = end;
                    List<Mark> marks = retrying(() -> items.withLockRetry(s -> {
                        List<Mark> m = writeItems(chunk);
                        progress("items", upTo);
                        return m;
                    }));
                    publish(marks);
                }
                at = end;
            }
            int base = all.size();
            for (int i = 0; i < linked.size(); i += LINK_CHUNK) {
                int end = Math.min(linked.size(), i + LINK_CHUNK);
                if (base + end <= from) continue;
                List<Planned> chunk = linked.subList(Math.max(i, from - base), end);
                int upTo = base + end;
                List<Mark> marks = writeLinks(chunk, upTo);
                publish(marks);
            }
            base += linked.size();
            for (int i = 0; i < documented.size(); i++) {
                if (base + i + 1 <= from) continue;
                List<Mark> marks = writeDocument(documented.get(i), base + i + 1);
                publish(marks);
            }
            base += documented.size();
            if (base + 1 > from) writeDeletions(base + 1);
        }

        private void progress(String phase, int upTo) {
            done = upTo;
            repo.progress(runId, phase, upTo, total, JSON.writeValueAsString(sum));
        }

        // ---- items and child rows

        /** One field's news: what the import's row of the item gets. */
        private final class Pending {
            final long itemId;
            final ItemType type;
            final Long parentId;
            final boolean reviewed;
            final Prov was;
            final Map<String, Object> seen;
            final Map<String, Object> wrote;
            final Map<String, Object> proposals;
            final Set<String> written = new LinkedHashSet<>();
            boolean touched;
            boolean made;

            Pending(long itemId, ItemType type, Long parentId, Prov was, boolean reviewed) {
                this.itemId = itemId;
                this.type = type;
                this.parentId = parentId;
                this.was = was;
                this.reviewed = reviewed;
                this.seen = was == null ? new LinkedHashMap<>() : new LinkedHashMap<>(was.seen());
                this.wrote = was == null ? new LinkedHashMap<>() : new LinkedHashMap<>(was.wrote());
                this.proposals = was == null ? new LinkedHashMap<>() : new LinkedHashMap<>(was.proposals());
                this.made = was != null && was.made();
            }

            /** In the file again: a 삭제 제안 waiting for it goes, and the next time it is gone it is proposed again. */
            void back() {
                if (seen.remove(ABSENT) == null) return;
                proposals.remove(DELETE);
                touched = true;
            }

            /** Gone from the file: a 삭제 제안 of what an earlier run made, once, unless rejected since it was last gone. */
            void gone() {
                if (!made || seen.containsKey(ABSENT)) return;
                seen.put(ABSENT, plan.label());
                proposals.put(DELETE, Map.of("run", plan.label()));
                touched = true;
                sum.deletions++;
            }

            /**
             * A link column's news. The codes the file adds are written in place while the cell is still as the import
             * wrote it (and the item not reviewed), else proposed beside what the cell holds. The links the import made
             * that the file no longer names are a 삭제 제안: while still linked, and once, unless rejected since the file
             * last named them. Nothing is removed here. Returns the cell to write, or null.
             */
            List<String> links(String address, List<String> now, List<String> next) {
                boolean hasSeen = seen.containsKey(address);
                if (hasSeen && AnalysisRules.same(seen.get(address), next)) return null;
                List<String> before = hasSeen ? codes(seen.get(address)) : List.of();
                List<String> mine = wrote.containsKey(address) ? codes(wrote.get(address)) : List.of();
                String del = deleteOf(address);
                List<String> waiting = codes(proposals.get(del));
                seen.put(address, next);
                touched = true;
                Set<String> gone = new TreeSet<>();
                for (String c : mine) if (now.contains(c) && !next.contains(c) && (before.contains(c) || waiting.contains(c))) gone.add(c);
                for (String c : gone) if (!waiting.contains(c)) sum.deletions++;
                if (gone.isEmpty()) proposals.remove(del);
                else proposals.put(del, List.copyOf(gone));
                Set<String> cell = new TreeSet<>(now);
                if (!cell.addAll(next)) {
                    proposals.remove(address);
                    return null;
                }
                boolean ours = wrote.containsKey(address) ? AnalysisRules.same(now, mine) : now.isEmpty();
                if (!reviewed && ours) {
                    proposals.remove(address);
                    written.add(address);
                    return List.copyOf(cell);
                }
                proposals.put(address, List.copyOf(cell));
                sum.proposed++;
                return null;
            }

            /** Applies the rules to one field; returns the value to write, or null. */
            Object field(String address, Object current, Object next) {
                Act act = AnalysisRules.decide(reviewed, seen.containsKey(address), seen.get(address), wrote.containsKey(address), wrote.get(address),
                        current, next);
                switch (act) {
                    case NOTHING -> {
                        return null;
                    }
                    case WRITE -> {
                        seen.put(address, next);
                        proposals.remove(address);
                        touched = true;
                        if (AnalysisRules.same(current, next)) {
                            wrote.put(address, current);
                            return null;
                        }
                        written.add(address);
                        return next;
                    }
                    case SETTLED -> {
                        seen.put(address, next);
                        proposals.remove(address);
                        touched = true;
                        return null;
                    }
                    case PROPOSE -> {
                        seen.put(address, next);
                        proposals.put(address, next);
                        touched = true;
                        sum.proposed++;
                        return null;
                    }
                }
                return null;
            }

            Prov prov() {
                return new Prov(itemId, projectId, type, runId, was == null ? null : was.reviewedBy(), was == null ? null : was.reviewedAt(), seen, wrote,
                        proposals, was == null ? null : was.docSeq(), was == null ? null : was.docHash(), made);
            }

            Mark mark(Prov p) {
                return new Mark(itemId, type, parentId, unreviewed(p), p.proposals());
            }
        }

        private List<Mark> writeItems(List<Planned> chunk) {
            Map<String, AnalysisRepository.Existing> existing = new HashMap<>();
            Map<ItemType, Set<String>> codes = new HashMap<>();
            for (Planned p : chunk) codes.computeIfAbsent(p.type(), k -> new LinkedHashSet<>()).add(p.code());
            codes.forEach((t, c) -> repo.existing(projectId, t, c).forEach(x -> existing.put(key(t, x.code()), x)));
            Set<Long> parents = new TreeSet<>();
            existing.values().forEach(x -> parents.add(x.id()));
            Map<Long, Map<String, Long>> kids = new HashMap<>();
            Set<Long> lock = new TreeSet<>(parents);
            for (AnalysisRepository.ChildRow c : repo.children(parents)) {
                kids.computeIfAbsent(c.parentId(), k -> new HashMap<>()).putIfAbsent(c.code(), c.id());
                lock.add(c.id());
            }
            repo.lockItems(lock);
            Map<Long, Prov> provs = repo.lockProvs(lock);
            Map<Long, Map<String, Object>> current = repo.current(lock);

            List<NewItem> creates = new ArrayList<>();
            List<Object[]> createdWhat = new ArrayList<>(); // {Planned} or {PlannedChild, parentId, reviewed}
            List<FieldEdit> edits = new ArrayList<>();
            Map<Long, Pending> pending = new LinkedHashMap<>();
            List<Planned> newParents = new ArrayList<>();
            for (Planned p : chunk) {
                AnalysisRepository.Existing x = existing.get(key(p.type(), p.code()));
                if (x == null) {
                    creates.add(create(p.type(), null, p.code(), p.bizId(), p.values()));
                    createdWhat.add(new Object[] {p});
                    newParents.add(p);
                    continue;
                }
                Prov prov = provs.get(x.id());
                boolean reviewed = prov != null && prov.reviewed();
                Pending pd = pending.computeIfAbsent(x.id(), id -> new Pending(id, p.type(), null, prov, reviewed));
                pd.back();
                Map<String, Object> cur = current.getOrDefault(x.id(), Map.of());
                int before = pd.written.size();
                p.values().forEach((a, v) -> {
                    Object w = pd.field(a, cur.get(a), v);
                    if (w != null) edits.add(new FieldEdit(x.id(), a, w));
                });
                if (pd.written.size() > before) sum.updated++;
                else if (!pd.touched) sum.unchanged++;
                Map<String, Long> mine = kids.getOrDefault(x.id(), Map.of());
                for (PlannedChild c : p.children()) {
                    Long kid = mine.get(c.code());
                    if (kid == null) {
                        creates.add(create(c.type(), x.id(), c.code(), null, c.values()));
                        createdWhat.add(new Object[] {c, x.id(), reviewed});
                        continue;
                    }
                    Pending kd = pending.computeIfAbsent(kid, id -> new Pending(id, c.type(), x.id(), provs.get(id), reviewed));
                    kd.back();
                    Map<String, Object> kc = current.getOrDefault(kid, Map.of());
                    c.values().forEach((a, v) -> {
                        Object w = kd.field(a, kc.get(a), v);
                        if (w != null) edits.add(new FieldEdit(kid, a, w));
                    });
                }
                if (p.children().isEmpty()) continue; // a file without its rows says nothing of them
                Set<String> inFile = new HashSet<>();
                for (PlannedChild c : p.children()) inFile.add(c.code());
                mine.forEach((code, kid) -> {
                    Prov kp = provs.get(kid);
                    if (inFile.contains(code) || kp == null) return;
                    pending.computeIfAbsent(kid, id -> new Pending(id, kp.type(), x.id(), kp, reviewed)).gone();
                });
            }

            BatchResult first = items.applyAnalysis(u, projectId, new Batch(creates, edits, List.of(), List.of(), List.of()), cause);
            repo.recordBatch(first.batchId(), projectId, u.id(), clock.instant());
            Map<Planned, Long> madeParents = new HashMap<>();
            for (int i = 0; i < creates.size(); i++) {
                Long id = first.createdIds().get(i);
                Object[] what = createdWhat.get(i);
                if (id == null) {
                    sum.warn(where(what) + ": 만들지 못했습니다. " + reason(first.rejected(), i));
                    continue;
                }
                if (what[0] instanceof Planned p) {
                    madeParents.put(p, id);
                    sum.created++;
                    pending.put(id, made(id, p.type(), null, p.values(), false));
                } else {
                    PlannedChild c = (PlannedChild) what[0];
                    pending.put(id, made(id, c.type(), (Long) what[1], c.values(), (Boolean) what[2]));
                }
            }
            for (Rejection r : first.rejected()) {
                if (r.itemId() == null) continue;
                Pending pd = pending.get(r.itemId());
                if (pd != null && r.field() != null) pd.written.remove(r.field());
                sum.warn(r.itemId() + " " + (r.field() == null ? "" : r.field()) + ": " + r.message());
            }

            List<NewItem> childCreates = new ArrayList<>();
            List<Object[]> childWhat = new ArrayList<>();
            for (Planned p : newParents) {
                Long parent = madeParents.get(p);
                if (parent == null) continue;
                for (PlannedChild c : p.children()) {
                    childCreates.add(create(c.type(), parent, c.code(), null, c.values()));
                    childWhat.add(new Object[] {c, parent});
                }
            }
            if (!childCreates.isEmpty()) {
                BatchResult second = items.applyAnalysis(u, projectId, new Batch(childCreates, List.of(), List.of(), List.of(), List.of()), cause);
                repo.recordBatch(second.batchId(), projectId, u.id(), clock.instant());
                for (int i = 0; i < childCreates.size(); i++) {
                    Long id = second.createdIds().get(i);
                    Object[] what = childWhat.get(i);
                    PlannedChild c = (PlannedChild) what[0];
                    if (id == null) {
                        sum.warn(c.code() + ": 만들지 못했습니다. " + reason(second.rejected(), i));
                        continue;
                    }
                    pending.put(id, made(id, c.type(), (Long) what[1], c.values(), false));
                }
            }

            Set<Long> wroteIds = new TreeSet<>();
            pending.values().forEach(pd -> {
                if (!pd.written.isEmpty()) wroteIds.add(pd.itemId);
            });
            Map<Long, Map<String, Object>> after = repo.current(wroteIds);
            Map<Long, Prov> locked = repo.lockProvs(pending.keySet());
            List<Mark> marks = new ArrayList<>();
            for (Pending pd : pending.values()) {
                if (!pd.touched) continue;
                Map<String, Object> now = after.getOrDefault(pd.itemId, Map.of());
                for (String a : pd.written) {
                    Object v = now.get(a);
                    if (v == null) pd.wrote.remove(a);
                    else pd.wrote.put(a, v);
                }
                Prov held = locked.get(pd.itemId);
                Prov p = pd.prov();
                if (held != null && held.reviewed() && !pd.reviewed) p = withReview(p, held); // reviewed meanwhile
                repo.save(p);
                marks.add(pd.mark(p));
            }
            return marks;
        }

        private Pending made(long id, ItemType type, Long parentId, Map<String, Object> values, boolean reviewed) {
            Pending pd = new Pending(id, type, parentId, null, reviewed);
            pd.touched = true;
            pd.made = true;
            values.forEach((a, v) -> {
                if (AnalysisRules.empty(v)) return;
                pd.seen.put(a, v);
                pd.written.add(a);
            });
            return pd;
        }

        private NewItem create(ItemType type, Long parentId, String code, Long bizId, Map<String, Object> values) {
            Map<String, Object> v = new LinkedHashMap<>(values);
            v.put("code", code);
            if (bizId != null) v.put("biz", bizId);
            v.put("origin", "CURRENT");
            return new NewItem(type, parentId, null, v);
        }

        // ---- links

        private List<Mark> writeLinks(List<Planned> chunk, int upTo) {
            Map<String, Long> ids = ids(chunk);
            List<LinkCells.Cell> cells = new ArrayList<>();
            List<Long> cellItem = new ArrayList<>();
            for (Planned p : chunk) {
                Long id = ids.get(key(p.type(), p.code()));
                if (id == null) continue;
                p.links().forEach((col, codes) -> {
                    cells.add(new LinkCells.Cell(id, p.type(), col, String.join(", ", codes)));
                    cellItem.add(id);
                });
            }
            List<LinkCells.Diff> diffs = cells.isEmpty() ? List.of() : linkCells.plan(u, projectId, cells);
            List<Mark> marks = retrying(() -> tx.execute(s -> {
                Map<Long, Prov> provs = repo.lockProvs(new TreeSet<>(cellItem));
                Map<Long, Pending> pending = new LinkedHashMap<>();
                List<LinkCells.Cell> writes = new ArrayList<>();
                Map<Long, Map<String, List<String>>> written = new HashMap<>();
                for (int i = 0; i < cells.size(); i++) {
                    LinkCells.Cell c = cells.get(i);
                    LinkCells.Diff d = diffs.get(i);
                    if (d.refusal() != null) {
                        sum.warn(c.itemId() + " " + c.column() + ": " + d.refusal().message());
                        continue;
                    }
                    Prov prov = provs.get(c.itemId());
                    Pending pd = pending.computeIfAbsent(c.itemId(), id -> new Pending(id, c.type(), null, prov, prov != null && prov.reviewed()));
                    List<String> now = AnalysisRules.sorted(d.before().stream().map(l -> l.code()).toList());
                    List<String> next = AnalysisRules.sorted(LinkCells.parse(c.text()));
                    List<String> w = pd.links(c.column(), now, next);
                    if (w != null) {
                        writes.add(new LinkCells.Cell(c.itemId(), c.type(), c.column(), String.join(", ", w)));
                        written.computeIfAbsent(c.itemId(), k -> new HashMap<>()).put(c.column(), w);
                    }
                }
                if (!writes.isEmpty()) {
                    LinkCells.Applied done = linkCells.applyImport(u, projectId, writes, cause);
                    for (LinkCells.Diff d : done.cells()) {
                        if (d.refusal() != null) {
                            sum.warn(d.itemId() + " " + d.column() + ": " + d.refusal().message());
                            Pending pd = pending.get(d.itemId());
                            if (pd != null) pd.written.remove(d.column());
                            Map<String, List<String>> w = written.get(d.itemId());
                            if (w != null) w.remove(d.column());
                        } else {
                            sum.links += d.added().size() + d.removed().size();
                        }
                    }
                }
                List<Mark> m = new ArrayList<>();
                for (Pending pd : pending.values()) {
                    if (!pd.touched) continue;
                    written.getOrDefault(pd.itemId, Map.of()).forEach(pd.wrote::put);
                    Prov p = pd.prov();
                    repo.save(p);
                    m.add(pd.mark(p));
                }
                progress("links", upTo);
                return m;
            }));
            return marks;
        }

        // ---- documents

        private List<Mark> writeDocument(Planned p, int upTo) {
            AnalysisPlan.PlannedDoc d = p.doc();
            Long id = ids(List.of(p)).get(key(p.type(), p.code()));
            if (id == null) {
                tx.executeWithoutResult(s -> progress("documents", upTo));
                return List.of();
            }
            Prov prov = repo.prov(id).orElse(null);
            if (prov != null && d.hash().equals(prov.docHash())) {
                tx.executeWithoutResult(s -> progress("documents", upTo));
                return List.of();
            }
            Map<String, Long> refIds = refs(d.refs());
            Map<Long, Long> swap = new HashMap<>();
            for (AnalysisUpload.Ref r : d.refs()) {
                ItemType t = AnalysisCheck.anyType(r.type());
                Long to = t == null ? null : refIds.get(key(t, r.code()));
                if (to != null) swap.put(r.id(), to);
            }
            @SuppressWarnings("unchecked")
            Map<String, Object> doc = (Map<String, Object>) substitute(d.doc(), swap);
            String markdown = markdown(d.markdown(), refIds);
            DocImports.State state = docs.state(id).orElse(null);
            if (state == null) {
                sum.warn(p.code() + ": 문서가 없는 항목입니다.");
                tx.executeWithoutResult(s -> progress("documents", upTo));
                return List.of();
            }
            boolean reviewed = prov != null && prov.reviewed();
            boolean ours = prov != null && prov.docSeq() != null && prov.docSeq() == state.head();
            boolean inPlace = !reviewed && (state.blank() || ours);
            Instant now = clock.instant();
            Long seq = null;
            Long version = null;
            if (docs.holds(id, state.head(), doc)) {
                // Written already: by this run before it stopped (the write is outside the chunk's transaction), or by hand.
                seq = state.head();
            } else if (inPlace) {
                seq = docs.replace(id, doc, markdown, u.id(), cause, now);
                sum.documents++;
            } else {
                byte[] data = DocImports.state(doc, ThreadLocalRandom.current().nextLong(1, 1L << 32));
                version = tx.execute(s -> repo.insertNamed(id, plan.label(), data, runId, u.id(), now));
                sum.versions++;
            }
            Long wroteSeq = seq;
            Long versionId = version;
            return tx.execute(s -> {
                Prov held = repo.lockProvs(List.of(id)).get(id);
                Map<String, Object> proposals = held == null ? new LinkedHashMap<>() : new LinkedHashMap<>(held.proposals());
                if (versionId != null) proposals.put("document", Map.of("version", versionId, "name", plan.label()));
                else proposals.remove("document");
                Prov next = new Prov(id, projectId, p.type(), runId, held == null ? null : held.reviewedBy(), held == null ? null : held.reviewedAt(),
                        held == null ? new LinkedHashMap<>() : held.seen(), held == null ? new LinkedHashMap<>() : held.wrote(), proposals,
                        wroteSeq != null ? wroteSeq : held == null ? null : held.docSeq(), d.hash(), held != null && held.made());
                repo.save(next);
                progress("documents", upTo);
                return List.of(new Mark(id, p.type(), null, unreviewed(next), next.proposals()));
            });
        }

        // ---- what the file no longer has

        /**
         * The items an earlier run made that this file no longer has, among the 업무 and 유형 it covers (and only the 현행
         * 시스템 it names there, when each of its items there names one): each a 삭제 제안 the BA accepts (휴지통) or
         * rejects. One unit of the run, in chunks of {@link #CHUNK_ROWS}: a proposed item drops out of what is left, so a
         * run stopped in it goes on with the rest.
         */
        private void writeDeletions(int upTo) {
            Map<ItemType, Set<String>> codes = new HashMap<>();
            Map<String, Scope> scopes = new LinkedHashMap<>();
            for (Planned p : plan.items()) {
                codes.computeIfAbsent(p.type(), t -> new HashSet<>()).add(p.code());
                String k = p.bizId() + ":" + p.type();
                Scope sc = scopes.computeIfAbsent(k, x -> new Scope(p.bizId(), p.type(), new HashSet<>()));
                if (sc.systems() == null) continue;
                if (p.values().get("system") instanceof Number n) sc.systems().add(n.longValue());
                else scopes.put(k, new Scope(p.bizId(), p.type(), null));
            }
            for (Scope sc : scopes.values()) {
                while (true) {
                    List<Mark> marks = tx.execute(s -> {
                        List<Long> ids = repo.absent(projectId, sc.bizId(), sc.type(), sc.systems(), codes.get(sc.type()), CHUNK_ROWS);
                        List<Mark> m = new ArrayList<>();
                        for (Prov held : repo.lockProvs(ids).values()) {
                            Pending pd = new Pending(held.itemId(), held.type(), null, held, held.reviewed());
                            pd.gone();
                            if (!pd.touched) continue;
                            Prov next = pd.prov();
                            repo.save(next);
                            m.add(pd.mark(next));
                        }
                        if (!m.isEmpty()) progress("deletions", done);
                        return m;
                    });
                    if (marks == null || marks.isEmpty()) break;
                    publish(marks);
                }
            }
            tx.executeWithoutResult(s -> progress("deletions", upTo));
        }

        private Map<String, Long> ids(List<Planned> ps) {
            Map<String, Long> out = new HashMap<>();
            Map<ItemType, Set<String>> codes = new HashMap<>();
            for (Planned p : ps) codes.computeIfAbsent(p.type(), k -> new LinkedHashSet<>()).add(p.code());
            codes.forEach((t, c) -> repo.existing(projectId, t, c).forEach(x -> out.put(key(t, x.code()), x.id())));
            return out;
        }

        private Map<String, Long> refs(List<AnalysisUpload.Ref> refs) {
            Set<String> codes = new LinkedHashSet<>();
            for (AnalysisUpload.Ref r : refs) codes.add(r.code());
            return repo.idsByTypeAndCode(projectId, codes);
        }

        private void publish(List<Mark> marks) {
            if (!marks.isEmpty()) events.publishEvent(new AnalysisChangedEvent(projectId, marks));
        }
    }

    /** The proposal of the links of {@code column} the import made that the file no longer names: their codes. */
    static String deleteOf(String column) {
        return DELETE + ":" + column;
    }

    /** The 업무 and 유형 a file covers; {@code systems}: the 현행 시스템 its items there name, or null for any. */
    private record Scope(long bizId, ItemType type, Set<Long> systems) {}

    /** Link codes as a run keeps them in seen, wrote and proposals: none when not a list. */
    static List<String> codes(Object v) {
        if (!(v instanceof List<?> l)) return List.of();
        return l.stream().map(String::valueOf).toList();
    }

    /** AI 작성 · 검토 전: not reviewed, and the import wrote something of it (a field, a child row or its document). */
    static boolean unreviewed(Prov p) {
        return !p.reviewed() && (!p.wrote().isEmpty() || p.docSeq() != null);
    }

    private static Prov withReview(Prov p, Prov held) {
        return new Prov(p.itemId(), p.projectId(), p.type(), p.runId(), held.reviewedBy(), held.reviewedAt(), p.seen(), p.wrote(), p.proposals(),
                p.docSeq(), p.docHash(), p.made());
    }

    private static String key(ItemType type, String code) {
        return type.name() + "\u0000" + code;
    }

    private static String where(Object[] what) {
        return what[0] instanceof Planned p ? p.where() : ((PlannedChild) what[0]).code();
    }

    private static String reason(List<Rejection> rejected, int createIndex) {
        for (Rejection r : rejected) if (r.createIndex() != null && r.createIndex() == createIndex) return r.message();
        return "";
    }

    /**
     * The document with each chip's placeholder id the item's; a chip whose item is gone (deleted since the check) is its
     * label as text.
     */
    static Object substitute(Object node, Map<Long, Long> swap) {
        if (node instanceof Map<?, ?> m) {
            Map<String, Object> out = new LinkedHashMap<>();
            m.forEach((k, v) -> out.put(String.valueOf(k), substitute(v, swap)));
            if ("itemMention".equals(out.get("type")) && out.get("attrs") instanceof Map<?, ?> a && a.get("id") instanceof Number n && n.longValue() < 0) {
                Long to = swap.get(n.longValue());
                if (to == null) {
                    Map<String, Object> text = new LinkedHashMap<>();
                    text.put("type", "text");
                    if (out.get("marks") != null) text.put("marks", out.get("marks"));
                    text.put("text", String.valueOf(a.get("label")));
                    return text;
                }
                Map<String, Object> attrs = new LinkedHashMap<>();
                a.forEach((k, v) -> attrs.put(String.valueOf(k), v));
                attrs.put("id", to);
                out.put("attrs", attrs);
            }
            return out;
        }
        if (node instanceof List<?> l) {
            List<Object> out = new ArrayList<>(l.size());
            for (Object o : l) out.add(substitute(o, swap));
            return out;
        }
        return node;
    }

    /** The markdown as the export writes it: each {@code item:<유형>/<코드>} link the item's own path. */
    private static String markdown(String md, Map<String, Long> ids) {
        if (md == null) return "";
        Matcher m = ITEM_LINK.matcher(md);
        StringBuilder sb = new StringBuilder();
        while (m.find()) {
            ItemType t = AnalysisCheck.anyType(java.net.URLDecoder.decode(m.group(1), java.nio.charset.StandardCharsets.UTF_8));
            Long id = t == null ? null : ids.get(key(t, java.net.URLDecoder.decode(m.group(2), java.nio.charset.StandardCharsets.UTF_8)));
            m.appendReplacement(sb, Matcher.quoteReplacement(id == null ? m.group() : "](/items/" + id + ")"));
        }
        m.appendTail(sb);
        return sb.toString();
    }

    /**
     * Runs {@code work} again while another writer holds its lists past the batch's deadline (an Excel import of the same
     * list): a background run waits its turn instead of failing.
     */
    private static <T> T retrying(java.util.function.Supplier<T> work) {
        long deadline = System.nanoTime() + java.time.Duration.ofMinutes(10).toNanos();
        while (true) {
            try {
                return work.get();
            } catch (ApiException e) {
                if (!ItemService.BUSY.equals(e.code()) || System.nanoTime() > deadline) throw e;
                try {
                    Thread.sleep(2_000);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    throw e;
                }
            }
        }
    }
}
