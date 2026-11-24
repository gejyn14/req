package req.item;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.item.FieldAddress.Core;
import req.item.ItemRepository.HistoryRow;
import req.meta.ItemType;
import req.project.Permissions;
import req.template.FieldValueException;
import req.template.ResolvedTemplate;
import req.template.TemplateContexts;
import req.template.TemplateService;

/**
 * One batch inside its transaction (see {@link ItemService} for the rules and the lock order). Steps run in a fixed
 * order: restores, creates, edits, moves, deletes. Cell validation is in {@link Cells}.
 *
 * <p>Creates cost the same per row however large the batch: each list's live codes and last sort key are read once
 * (the batch holds the list's lock, so they stay right), codes and keys are worked out here, and the new rows are written
 * in multi-row statements. A create waits in {@link #pending} until then; anything that reads the list from the database
 * (a position after a given item, a lookup by code) writes the waiting creates first, and so does the end of the step.
 * The unique code indexes still have the last word: a row they refuse is rejected as DUPLICATE_CODE. Every other write
 * goes to the database at once, so the rows held here match it.
 */
final class BatchRun {

    /** The collaborators every run uses. */
    record Deps(ItemRepository repo, TemplateService templates, TemplateContexts lookups, Permissions permissions, CodeGenerator codes,
            ApplicationEventPublisher events) {}

    /** Where a batch's time goes; logged at DEBUG after each batch. */
    enum Phase { LOCK, RESTORES, CREATES, LIST_READS, INSERTS, EDITS, MOVES, DELETES, HISTORY, READ_BACK }

    /** A create whose row waits to be written, or a rejection queued behind such creates so the order stays as they ran. */
    private record Pending(int index, ItemRow row, String searchText, List<Rejection> cellErrors, Rejection rejection) {}

    /** Waiting creates are written once there are this many. */
    static final int INSERT_ROWS = 1_000;

    private static final Logger log = LoggerFactory.getLogger(BatchRun.class);
    static final String NOT_FOUND = "항목을 찾을 수 없습니다.";
    private static final String FORBIDDEN = "권한이 없습니다.";
    private static final Set<ItemType> PARENT_TYPES = parentTypes();

    private final ItemRepository repo;
    private final Permissions permissions;
    private final CodeGenerator codes;
    private final ApplicationEventPublisher events;
    private final UserPrincipal u;
    private final long projectId;
    private final Instant now;
    private final TransactionStatus status;
    private final Cells cells;
    private final UUID batchId = UUID.randomUUID();
    private final Map<Long, ItemRow> rows = new HashMap<>();
    private final Map<Long, String> lastAfter = new HashMap<>();
    private final List<Rejection> rejected = new ArrayList<>();
    private final Set<Long> changed = new LinkedHashSet<>();
    private final Set<Long> deleted = new LinkedHashSet<>();
    private final List<HistoryRow> history = new ArrayList<>();
    private final List<Long> created = new ArrayList<>();
    private final Map<String, Set<String>> liveCodes = new HashMap<>(); // per code scope, this batch's creates included
    private final Map<String, String> lastKeys = new HashMap<>(); // per list (null when empty), this batch's creates included
    private final List<Pending> pending = new ArrayList<>();
    private CodeGenerator.Numbering numbering;
    private Optional<Long> defaultBiz;
    private final long[] spent = new long[Phase.values().length];
    private Phase phase;
    private long phaseStart;

    BatchRun(Deps d, UserPrincipal u, long projectId, Instant now, TransactionStatus status) {
        this.repo = d.repo();
        this.permissions = d.permissions();
        this.codes = d.codes();
        this.events = d.events();
        this.u = u;
        this.projectId = projectId;
        this.now = now;
        this.status = status;
        this.cells = new Cells(d.repo(), d.templates(), d.lookups(), projectId, this::flush);
    }

    BatchResult run(Batch b) {
        long started = System.nanoTime();
        enter(Phase.LOCK);
        lock(b);
        enter(Phase.RESTORES);
        b.restores().forEach(this::restore);
        enter(Phase.CREATES);
        created.addAll(Collections.nCopies(b.creates().size(), null));
        for (int i = 0; i < b.creates().size(); i++) create(i, b.creates().get(i));
        flush();
        numbering.save();
        enter(Phase.EDITS);
        b.edits().forEach(this::edit);
        enter(Phase.MOVES);
        b.moves().forEach(this::move);
        enter(Phase.DELETES);
        b.deletes().forEach(this::delete);
        enter(Phase.HISTORY);
        repo.insertHistory(batchId, u.id(), now, history);

        enter(Phase.READ_BACK);
        Set<Long> touched = new LinkedHashSet<>(changed);
        touched.addAll(deleted);
        Map<Long, ItemDto> finals = new HashMap<>();
        repo.byIds(touched).forEach(d -> finals.put(d.id(), d));
        BatchResult result = new BatchResult(batchId, changed.stream().map(finals::get).toList(), deleted.stream().map(finals::get).toList(),
                List.copyOf(rejected), Collections.unmodifiableList(created));
        if (!touched.isEmpty()) publishAfterCommit(new ItemsChangedEvent(projectId, u.id(), result));
        enter(null);
        if (log.isDebugEnabled()) log.debug("batch {}: {} creates, {} edits, {} moves, {} deletes, {} restores in {} ms ({})", batchId,
                b.creates().size(), b.edits().size(), b.moves().size(), b.deletes().size(), b.restores().size(),
                (System.nanoTime() - started) / 1_000_000, timings());
        return result;
    }

    /** Charges the time since the last switch to the running phase and starts {@code p} (null: none); the phase it ended. */
    private Phase enter(Phase p) {
        long t = System.nanoTime();
        if (phase != null) spent[phase.ordinal()] += t - phaseStart;
        Phase was = phase;
        phase = p;
        phaseStart = t;
        return was;
    }

    /** "LOCK=3 CREATES=120 ..." in ms, the phases that ran. */
    private String timings() {
        StringBuilder sb = new StringBuilder();
        for (Phase p : Phase.values()) {
            if (spent[p.ordinal()] > 0) sb.append(sb.isEmpty() ? "" : " ").append(p).append('=').append(spent[p.ordinal()] / 1_000_000);
        }
        return sb.toString();
    }

    private void lock(Batch b) {
        Set<Long> ids = new TreeSet<>();
        Set<Long> parents = new TreeSet<>(); // items whose children this batch may change too
        for (FieldEdit e : b.edits()) {
            ids.add(e.itemId());
            if (Core.BIZ.address.equals(e.field())) parents.add(e.itemId());
        }
        for (Move m : b.moves()) ids.add(m.itemId());
        for (NewItem n : b.creates()) if (n.parentId() != null) ids.add(n.parentId());
        ids.addAll(b.deletes());
        ids.addAll(b.restores());
        parents.addAll(b.deletes());
        parents.addAll(b.restores());
        for (ItemRow r : repo.lock(projectId, ids, parents)) rows.put(r.id, r);

        Set<String> lists = new TreeSet<>();
        Set<ItemType> numbered = EnumSet.noneOf(ItemType.class);
        for (NewItem n : b.creates()) {
            if (n.type() == null) continue;
            lists.add(listKey(n.type(), n.type().kind() == ItemType.Kind.CHILD ? n.parentId() : null));
            if (Cells.text(n.values().get(Core.CODE.address)) == null) numbered.add(n.type());
        }
        for (FieldEdit e : b.edits()) if (Core.CODE.address.equals(e.field())) addList(lists, rows.get(e.itemId()));
        for (Move m : b.moves()) addList(lists, rows.get(m.itemId()));
        Set<Long> restoring = new HashSet<>(b.restores());
        for (ItemRow r : rows.values()) {
            if (restoring.contains(r.id) || (r.parentId != null && restoring.contains(r.parentId))) addList(lists, r);
        }
        lists.forEach(repo::lockList);
        numbering = codes.lock(projectId, numbered);
    }

    private String listKey(ItemType type, Long parentId) {
        return "item-list:" + projectId + ":" + type.name() + ":" + (parentId == null ? "" : parentId);
    }

    private void addList(Set<String> lists, ItemRow r) {
        if (r != null) lists.add(listKey(r.type, r.parentId));
    }

    // ---- the five steps

    private void restore(long id) {
        ItemRow r = editable(id, true);
        if (r == null || !r.deleted()) return;
        if (r.parentId != null && !repo.live(r.parentId)) {
            reject(null, id, null, "INVALID_PARENT", "상위 항목이 삭제되어 있습니다.");
            return;
        }
        Optional<UUID> deletedIn = repo.lastDeleteBatch(id);
        if (!undelete(r) || deletedIn.isEmpty() || !PARENT_TYPES.contains(r.type)) return;
        for (ItemRow c : repo.lockChildrenDeletedIn(id, deletedIn.get())) { // the children that went with it
            rows.put(c.id, c);
            undelete(c);
        }
    }

    /** Checks one create and queues its row; {@link #flush} writes it and fills in {@link #created}. */
    private void create(int index, NewItem n) {
        ItemType type = n.type();
        if (type == null) {
            reject(index, null, null, "INVALID_TYPE", "항목 유형이 없습니다.");
            return;
        }
        ItemRow parent = null;
        if (type.kind() == ItemType.Kind.CHILD) {
            parent = n.parentId() == null ? null : rows.get(n.parentId());
            if (parent == null || parent.deleted() || parent.type != type.parent()) {
                reject(index, null, null, "INVALID_PARENT", "상위 항목을 찾을 수 없습니다.");
                return;
            }
        } else if (n.parentId() != null) {
            reject(index, null, null, "INVALID_PARENT", "하위 항목 유형이 아닙니다.");
            return;
        }
        ItemRow r = new ItemRow();
        r.projectId = projectId;
        r.type = type;
        r.createdBy = u.id();
        r.updatedBy = u.id();
        r.updatedAt = now;
        Map<String, Object> values = n.values();
        boolean noBiz = false;
        if (parent != null) { // a child always takes its parent's 업무; a biz value in the create is ignored
            r.parentId = parent.id;
            r.bizId = parent.bizId;
        } else if (Cells.text(values.get(Core.BIZ.address)) != null) {
            try {
                r.bizId = (Long) cells.value(type, null, FieldAddress.BIZ, Core.BIZ.address, values.get(Core.BIZ.address));
            } catch (FieldValueException e) {
                reject(index, null, Core.BIZ.address, e.code(), e.getMessage());
                return;
            }
        } else if (type != ItemType.GOAL) {
            r.bizId = defaultBiz();
            noBiz = r.bizId == null;
        }
        if (!permissions.canCreate(u, type, r.bizId)) {
            boolean needsBiz = noBiz && (u.role() == Role.BA || u.role() == Role.DEV);
            reject(index, null, null, "FORBIDDEN", needsBiz ? "담당 업무가 없습니다" : FORBIDDEN);
            return;
        }
        ResolvedTemplate t = cells.template(type, r.bizId);
        if (!t.statuses().isEmpty()) r.status = t.statuses().get(0);
        String code = null;
        Set<String> taken = liveCodes(type, r.parentId);
        if (Cells.text(values.get(Core.CODE.address)) != null) {
            try {
                code = (String) cells.value(type, r.bizId, FieldAddress.CODE, Core.CODE.address, values.get(Core.CODE.address));
            } catch (FieldValueException e) {
                reject(index, null, Core.CODE.address, e.code(), e.getMessage());
                return;
            }
            if (taken.contains(code)) {
                reject(index, null, Core.CODE.address, "DUPLICATE_CODE", duplicate(code));
                return;
            }
        }
        List<Rejection> cellErrors = new ArrayList<>(); // reported only when the row is created
        for (Map.Entry<String, Object> v : values.entrySet()) {
            String field = v.getKey();
            if (Core.CODE.address.equals(field) || Core.BIZ.address.equals(field)) continue;
            FieldAddress a = FieldAddress.parse(field);
            try {
                r.set(a, cells.value(type, r.bizId, a, field, v.getValue()));
            } catch (FieldValueException e) {
                cellErrors.add(new Rejection(index, null, field, e.code(), e.getMessage()));
            }
        }
        r.code = code != null ? code : numbering.next(type, taken::contains);
        r.sortKey = newSortKey(type, r.parentId, n.afterId());
        taken.add(r.code);
        pending.add(new Pending(index, r, SearchText.of(r.dto(), t), cellErrors, null));
        if (pending.size() >= INSERT_ROWS) flush();
    }

    /**
     * Writes the waiting creates in their order and settles each: created (its cell errors reported, history recorded), or
     * DUPLICATE_CODE when a unique index refused the code (another transaction holds it). Queued rejections keep their place.
     */
    private void flush() {
        if (pending.isEmpty()) return;
        Phase was = enter(Phase.INSERTS);
        List<Pending> waiting = List.copyOf(pending);
        pending.clear(); // rejections below go straight to the list
        List<ItemRow> newRows = new ArrayList<>();
        List<String> searchTexts = new ArrayList<>();
        for (Pending p : waiting) {
            if (p.row() == null) continue;
            newRows.add(p.row());
            searchTexts.add(p.searchText());
        }
        Iterator<Long> ids = repo.insert(newRows, searchTexts, now).iterator();
        for (Pending p : waiting) {
            ItemRow r = p.row();
            if (r == null) {
                rejected.add(p.rejection());
                continue;
            }
            Long id = ids.next();
            if (id == null) {
                reject(p.index(), null, Core.CODE.address, "DUPLICATE_CODE", duplicate(r.code));
                continue;
            }
            r.id = id;
            rows.put(r.id, r);
            created.set(p.index(), r.id);
            rejected.addAll(p.cellErrors());
            record(r.id, "CREATE", null, null, r.snapshot());
            changed.add(r.id);
        }
        enter(was);
    }

    private void edit(FieldEdit e) {
        ItemRow r = editable(e.itemId(), e.field(), false);
        if (r == null) return;
        FieldAddress a = FieldAddress.parse(e.field());
        if (a != null && a.core() == Core.BIZ && r.parentId != null) {
            reject(null, r.id, e.field(), "FORBIDDEN", "하위 항목의 업무는 상위 항목을 따릅니다.");
            return;
        }
        Object v;
        try {
            v = cells.value(r.type, r.bizId, a, e.field(), e.value());
        } catch (FieldValueException ex) {
            reject(null, r.id, e.field(), ex.code(), ex.getMessage());
            return;
        }
        if (cells.same(r.get(a), v)) return;
        // Moving an item to another 업무 needs the right to edit it there as well.
        if (a.core() == Core.BIZ && !permissions.canEdit(u, r.type, (Long) v, r.createdBy)) {
            reject(null, r.id, e.field(), "FORBIDDEN", FORBIDDEN);
            return;
        }
        boolean codeFree = a.core() != Core.CODE || !repo.codeTaken(projectId, r.type, r.parentId, (String) v, r.id);
        if (!codeFree || !write(r, a, v)) {
            reject(null, r.id, e.field(), "DUPLICATE_CODE", duplicate((String) v));
            return;
        }
        if (a.core() == Core.BIZ && PARENT_TYPES.contains(r.type)) {
            for (ItemRow c : repo.lockChildren(r.id)) {
                rows.put(c.id, c);
                if (!Objects.equals(c.bizId, v)) write(c, FieldAddress.BIZ, v);
            }
        }
    }

    private void move(Move m) {
        ItemRow r = editable(m.itemId(), null, false);
        if (r == null) return;
        String lo = null;
        if (m.afterId() != null) {
            if (m.afterId() == r.id) return;
            Optional<String> anchor = repo.liveSortKey(projectId, r.type, r.parentId, m.afterId());
            if (anchor.isEmpty()) {
                reject(null, r.id, null, "INVALID_POSITION", "옮길 위치를 찾을 수 없습니다.");
                return;
            }
            lo = anchor.get();
        }
        String hi = lo == null ? repo.firstSortKey(projectId, r.type, r.parentId, r.id)
                : repo.nextSortKey(projectId, r.type, r.parentId, lo, r.id);
        if ((lo == null || r.sortKey.compareTo(lo) > 0) && (hi == null || r.sortKey.compareTo(hi) < 0)) return; // already there
        String old = r.sortKey;
        r.sortKey = SortKeys.between(lo, hi);
        repo.setSortKey(r.id, r.sortKey, u.id(), now);
        touch(r);
        record(r.id, "MOVE", null, old, r.sortKey);
        changed.add(r.id);
    }

    private void delete(long id) {
        ItemRow r = editable(id, true);
        if (r == null || r.deleted()) return;
        markDeleted(r);
        if (!PARENT_TYPES.contains(r.type)) return;
        for (ItemRow c : repo.lockChildren(id)) {
            rows.put(c.id, c);
            if (!c.deleted()) markDeleted(c);
        }
    }

    // ---- writes

    /** One cell to the database (a code change inside a savepoint); false when the code turned out to be taken. */
    private boolean write(ItemRow r, FieldAddress a, Object v) {
        Object old = r.get(a);
        r.set(a, v);
        String search = SearchText.of(r.dto(), cells.template(r.type, r.bizId));
        Runnable sql = a.isField() ? () -> repo.setField(r.id, a.key(), v, search, u.id(), now)
                : () -> repo.setCore(r.id, a.core(), r.column(a.core()), search, u.id(), now);
        if (a.core() == Core.CODE) {
            if (!inSavepoint(sql)) {
                r.set(a, old);
                return false;
            }
        } else {
            sql.run();
        }
        touch(r);
        record(r.id, "UPDATE", a.text(), old, r.get(a));
        if (!r.deleted()) changed.add(r.id);
        return true;
    }

    private boolean undelete(ItemRow r) {
        if (repo.codeTaken(projectId, r.type, r.parentId, r.code, r.id) || !inSavepoint(() -> repo.setDeleted(r.id, null, u.id(), now))) {
            reject(null, r.id, Core.CODE.address, "DUPLICATE_CODE", duplicate(r.code));
            return false;
        }
        r.deletedAt = null;
        touch(r);
        record(r.id, "RESTORE", null, null, null);
        deleted.remove(r.id);
        changed.add(r.id);
        // The old place is kept unless a live sibling took the key meanwhile; then it goes right after that sibling.
        if (repo.sortKeyTaken(projectId, r.type, r.parentId, r.sortKey, r.id)) {
            String old = r.sortKey;
            r.sortKey = SortKeys.between(old, repo.nextSortKey(projectId, r.type, r.parentId, old, r.id));
            repo.setSortKey(r.id, r.sortKey, u.id(), now);
            touch(r);
            record(r.id, "MOVE", null, old, r.sortKey);
        }
        return true;
    }

    private void markDeleted(ItemRow r) {
        repo.setDeleted(r.id, now, u.id(), now);
        r.deletedAt = now;
        touch(r);
        record(r.id, "DELETE", null, null, null);
        changed.remove(r.id);
        deleted.add(r.id);
    }

    /** Runs a write that a unique index may refuse; the savepoint keeps the rest of the batch alive. */
    private boolean inSavepoint(Runnable write) {
        Object sp = status.createSavepoint();
        try {
            write.run();
            status.releaseSavepoint(sp);
            return true;
        } catch (DuplicateKeyException e) {
            status.rollbackToSavepoint(sp);
            return false;
        }
    }

    // ---- helpers

    /** The locked row the user may change (deleted ones only when {@code deletedOk}), or null after recording why not. */
    private ItemRow editable(long id, String field, boolean deletedOk) {
        ItemRow r = rows.get(id);
        if (r == null || (r.deleted() && !deletedOk)) {
            reject(null, id, field, "NOT_FOUND", NOT_FOUND);
            return null;
        }
        if (!permissions.canEdit(u, r.type, r.bizId, r.createdBy)) {
            reject(null, id, field, "FORBIDDEN", FORBIDDEN);
            return null;
        }
        return r;
    }

    private ItemRow editable(long id, boolean deletedOk) {
        return editable(id, null, deletedOk);
    }

    /**
     * After {@code afterId} (creates sharing it follow each other in batch order), else after the list's last key. A
     * position after an item is found in the database, with the waiting creates written first.
     */
    private String newSortKey(ItemType type, Long parentId, Long afterId) {
        String list = listKey(type, parentId);
        String last = lastKey(list, type, parentId);
        String key = null;
        if (afterId != null) {
            flush();
            Phase was = enter(Phase.LIST_READS);
            Optional<String> anchor = repo.liveSortKey(projectId, type, parentId, afterId);
            if (anchor.isPresent()) {
                String lo = lastAfter.getOrDefault(afterId, anchor.get());
                key = SortKeys.between(lo, repo.nextSortKey(projectId, type, parentId, lo, 0));
                lastAfter.put(afterId, key);
            }
            enter(was);
        }
        if (key == null) key = SortKeys.between(last, null);
        if (last == null || key.compareTo(last) > 0) lastKeys.put(list, key);
        return key;
    }

    /** The list's last live sort key, read once; this batch's creates move it on. */
    private String lastKey(String list, ItemType type, Long parentId) {
        if (!lastKeys.containsKey(list)) {
            Phase was = enter(Phase.LIST_READS);
            lastKeys.put(list, repo.lastSortKey(projectId, type, parentId));
            enter(was);
        }
        return lastKeys.get(list);
    }

    /** The live codes a create's code must not repeat (see {@link ItemRepository#codeTaken}), read once; creates add theirs. */
    private Set<String> liveCodes(ItemType type, Long parentId) {
        String scope = parentId == null ? type.name() : "#" + parentId;
        Set<String> codes = liveCodes.get(scope);
        if (codes == null) {
            Phase was = enter(Phase.LIST_READS);
            codes = repo.liveCodes(projectId, type, parentId);
            liveCodes.put(scope, codes);
            enter(was);
        }
        return codes;
    }

    private Long defaultBiz() {
        if (defaultBiz == null) defaultBiz = Optional.ofNullable(repo.defaultBiz(u.id(), projectId));
        return defaultBiz.orElse(null);
    }

    private void touch(ItemRow r) {
        r.version++;
        r.updatedBy = u.id();
        r.updatedAt = now;
    }

    private void record(long itemId, String op, String field, Object oldValue, Object newValue) {
        history.add(new HistoryRow(itemId, op, field, oldValue, newValue));
    }

    private void reject(Integer createIndex, Long itemId, String field, String code, String message) {
        Rejection r = new Rejection(createIndex, itemId, field, code, message);
        if (pending.isEmpty()) rejected.add(r);
        else pending.add(new Pending(-1, null, null, null, r)); // behind the creates still waiting, as it happened
    }

    private void publishAfterCommit(ItemsChangedEvent e) {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                events.publishEvent(e);
            }
        });
    }

    private static Set<ItemType> parentTypes() {
        Set<ItemType> s = EnumSet.noneOf(ItemType.class);
        for (ItemType t : ItemType.values()) if (t.parent() != null) s.add(t.parent());
        return s;
    }

    private static String duplicate(String code) {
        return "이미 있는 코드입니다: " + code;
    }
}
