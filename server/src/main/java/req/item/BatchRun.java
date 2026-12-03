package req.item;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.change.Cause;
import req.change.Change;
import req.change.ChangeLog;
import req.change.Origin;
import req.change.Summary;
import req.flow.Transitions;
import req.item.FieldAddress.Core;
import req.item.ItemRepository.HistoryRow;
import req.mention.MentionIndex;
import req.meta.ItemType;
import req.project.Permissions;
import req.template.FieldValueException;
import req.template.ResolvedTemplate;
import req.template.RichText;
import req.template.TemplateContexts;
import req.template.TemplateService;

/**
 * One batch inside its transaction (see {@link ItemService} for the rules and the lock order). Steps run in a fixed
 * order: restores, creates, edits, moves, deletes. Cell validation is in {@link Cells}.
 *
 * <p>Creates cost the same per row however large the batch: each list's last sort key, each anchor's key and the key
 * after it, and the codes the creates could take (a few of them probed, or with many creates every live code of the
 * scope) are read once (the batch holds the list's lock, so they stay right); codes and keys are worked out here, and
 * the new rows are written in multi-row statements. A create waits in {@link #pending} until then; a lookup by code and
 * an anchor not found write the waiting creates first, and so does the end of the step. The unique code indexes still
 * have the last word: a row they refuse is rejected as DUPLICATE_CODE.
 *
 * <p>Edits write their cells in multi-row statements too: each changed row waits in {@link #updates} with its changed
 * columns and keys until the end of the step, or until something reads or writes it in the database first (a code
 * change, a parent's children). Every other write goes to the database at once, so the rows held here match it.
 */
final class BatchRun {

    /** The collaborators every run uses. */
    record Deps(ItemRepository repo, TemplateService templates, TemplateContexts lookups, Permissions permissions, CodeGenerator codes,
            ApplicationEventPublisher events, ChangeLog changes, MentionIndex mentions) {}

    /** Where a batch's time goes; logged at DEBUG after each batch. */
    enum Phase { LOCK, RESTORES, CREATES, LIST_READS, INSERTS, EDITS, UPDATES, MOVES, DELETES, HISTORY, MENTIONS, QUEUE, READ_BACK }

    /** A create whose row waits to be written, or a rejection queued behind such creates so the order stays as they ran. */
    private record Pending(int index, ItemRow row, String searchText, List<Rejection> cellErrors, Rejection rejection) {}

    /** An item creates go after: its key, and the list's next key after it when first read (null: it was last). */
    private record Anchor(String key, String next) {}

    /** A row's cell writes waiting for {@link #writeUpdates}: the columns and template keys, how many cells, the last search text. */
    private static final class Update {
        final ItemRow row;
        final Set<Core> columns = EnumSet.noneOf(Core.class);
        final Set<String> keys = new LinkedHashSet<>();
        int cells;
        String searchText;

        Update(ItemRow row) {
            this.row = row;
        }
    }

    /** Waiting creates are written once there are this many. */
    static final int INSERT_ROWS = 1_000;

    /**
     * Up to this many creates in one code scope, only the codes they could take are looked up; more, and the scope's live
     * codes are read at once. Measured on a 50,000-item list: probing 1,000 codes takes 3.9 ms, reading the list's codes
     * 13.7 ms (probes cost about 4 µs a code, the read about 0.3 µs a row).
     */
    static final int PROBE_CREATES = 1_000;

    /** Automatic codes looked up beyond a scope's own count of them, in case some were typed in by hand. */
    static final int PROBE_AHEAD = 8;

    private static final Logger log = LoggerFactory.getLogger(BatchRun.class);
    static final String NOT_FOUND = "항목을 찾을 수 없습니다.";
    static final String INVALID_OWNER = "INVALID_OWNER";
    static final String INVALID_PART = "INVALID_PART";
    private static final FieldAddress OWNER_ITEM = FieldAddress.of(Core.OWNER_ITEM);
    private static final FieldAddress OWNER_SEQ = FieldAddress.of(Core.OWNER_SEQ);
    private static final FieldAddress OWNER_PART = FieldAddress.of(Core.OWNER_PART);
    private static final String FORBIDDEN = "권한이 없습니다. 이 업무를 맡은 사람이나 관리자에게 부탁하세요.";
    private static final Set<ItemType> PARENT_TYPES = parentTypes();

    private final ItemRepository repo;
    private final Permissions permissions;
    private final CodeGenerator codes;
    private final ApplicationEventPublisher events;
    private final ChangeLog changes;
    private final MentionIndex mentionIndex;
    private final Writer writer;
    private final long actor;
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
    private final Map<String, LiveCodes> liveCodes = new HashMap<>(); // per code scope, this batch's creates included
    private final Map<String, Integer> createsIn = new HashMap<>(); // per code scope
    private final Map<String, Integer> automaticIn = new HashMap<>(); // creates with an automatic code, per code scope
    private final Map<String, List<String>> typedIn = new HashMap<>(); // the codes creates bring, per code scope
    private final Map<String, String> lastKeys = new HashMap<>(); // per list (null when empty), this batch's creates included
    private final Map<String, TreeSet<String>> batchKeys = new HashMap<>(); // per list, the keys this batch's creates got
    private final Map<String, Anchor> anchors = new HashMap<>(); // per list and anchor id (null: no such live item)
    private final List<Pending> pending = new ArrayList<>();
    private final Map<Long, Update> updates = new LinkedHashMap<>(); // by row id, in the order first written
    private final List<ReasonGiven> reasons = new ArrayList<>(); // the 작성완료 left with a reason, posted at the end
    private Set<Long> documented; // the rows whose document has text, read when a move into 작성완료 first asks
    private final Map<Long, ItemRepository.OwnerRow> owners = new HashMap<>(); // 소속 and 화면 요소 looked up, by id
    private final Map<Long, Integer> lastSeqs = new HashMap<>(); // per 소속, the last number given, this batch's included
    private CodeGenerator.Numbering numbering;
    private Optional<Long> defaultBiz;
    private final long[] spent = new long[Phase.values().length];
    private Phase phase;
    private long phaseStart;

    BatchRun(Deps d, Writer writer, long projectId, Instant now, TransactionStatus status) {
        this.repo = d.repo();
        this.permissions = d.permissions();
        this.codes = d.codes();
        this.events = d.events();
        this.changes = d.changes();
        this.mentionIndex = d.mentions();
        this.writer = writer;
        this.actor = writer.actorId();
        this.projectId = projectId;
        this.now = now;
        this.status = status;
        this.cells = new Cells(d.repo(), d.templates(), d.lookups(), projectId, this::flush);
    }

    BatchResult run(Batch b) {
        long started = System.nanoTime();
        if (writer instanceof Writer.Flow f) {
            for (HistoryEvent e : f.events()) record(e.itemId(), "EVENT", e.kind().field(), e.oldValue(), e.newValue(), e.cause());
        }
        enter(Phase.LOCK);
        lock(b);
        enter(Phase.RESTORES);
        b.restores().forEach(this::restore);
        enter(Phase.CREATES);
        count(b.creates());
        created.addAll(Collections.nCopies(b.creates().size(), null));
        for (int i = 0; i < b.creates().size(); i++) create(i, b.creates().get(i));
        flush();
        numbering.save();
        enter(Phase.EDITS);
        statusLast(b.edits()).forEach(this::edit);
        writeUpdates();
        enter(Phase.MOVES);
        b.moves().forEach(this::move);
        enter(Phase.DELETES);
        b.deletes().forEach(this::delete);
        for (ReasonGiven g : reasons) if (!rows.get(g.itemId()).deleted()) events.publishEvent(g); // req.comment posts it, in this transaction
        enter(Phase.HISTORY);
        Set<Long> continued = continueEdits();
        repo.insertHistory(batchId, actor, now, continued.isEmpty() ? history
                : history.stream().filter(h -> !continued.contains(h.itemId())).toList());
        enter(Phase.MENTIONS);
        List<Change> queued = historyChanges(continued);
        queued.addAll(mentions());
        enter(Phase.QUEUE);
        changes.append(projectId, new Cause(actor, writer.origin(), now), queued);

        enter(Phase.READ_BACK);
        Set<Long> touched = new LinkedHashSet<>(changed);
        touched.addAll(deleted);
        Map<Long, ItemDto> finals = new HashMap<>();
        repo.byIds(touched).forEach(d -> finals.put(d.id(), d));
        BatchResult result = new BatchResult(batchId, changed.stream().map(finals::get).toList(), deleted.stream().map(finals::get).toList(),
                List.copyOf(rejected), Collections.unmodifiableList(created));
        if (!touched.isEmpty()) publishAfterCommit(new ItemsChangedEvent(projectId, actor, result));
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
        lists.addAll(numberedOwners(b));
        for (Move m : b.moves()) addList(lists, rows.get(m.itemId()));
        Set<Long> restoring = new HashSet<>(b.restores());
        for (ItemRow r : rows.values()) {
            if (restoring.contains(r.id) || (r.parentId != null && restoring.contains(r.parentId))) addList(lists, r);
        }
        lists.forEach(repo::lockList);
        numbering = codes.lock(projectId, numbered);
    }

    private String listKey(ItemType type, Long parentId) {
        return listKey(projectId, type, parentId);
    }

    /** The advisory lock key of a list (project, type, parent). */
    static String listKey(long projectId, ItemType type, Long parentId) {
        return "item-list:" + projectId + ":" + type.name() + ":" + (parentId == null ? "" : parentId);
    }

    private void addList(Set<String> lists, ItemRow r) {
        if (r != null) lists.add(listKey(r.type, r.parentId));
    }

    /**
     * The advisory lock keys of the 소속 that BA 요구사항 of the batch may be numbered under, taken with the lists' (in one
     * key order) so two batches numbering under one 소속 take turns and never give a number twice. The 소속 and 화면 요소 the
     * batch names, and those of its rows, are read here at once.
     */
    private Set<String> numberedOwners(Batch b) {
        Set<String> keys = new TreeSet<>();
        Set<Long> named = new HashSet<>();
        for (NewItem n : b.creates()) {
            Long owner = idOf(n.values().get(Core.OWNER_ITEM.address));
            if (owner != null && n.type() == ItemType.BA_REQ) keys.add(ownerKey(owner));
            if (owner != null) named.add(owner);
            Long part = idOf(n.values().get(Core.OWNER_PART.address));
            if (part != null) named.add(part);
        }
        for (FieldEdit e : b.edits()) {
            FieldAddress a = FieldAddress.parse(e.field());
            Long id = idOf(e.value());
            if (a == null || !a.belonging() || id == null) continue;
            named.add(id);
            ItemRow r = rows.get(e.itemId());
            if (a.core() == Core.OWNER_ITEM && r != null && r.type == ItemType.BA_REQ) keys.add(ownerKey(id));
        }
        for (ItemRow r : rows.values()) {
            if (r.ownerItemId != null) named.add(r.ownerItemId);
            if (r.ownerPartId != null) named.add(r.ownerPartId);
        }
        for (ItemRepository.OwnerRow o : repo.ownerRows(named)) owners.put(o.id(), o);
        return keys;
    }

    private static String ownerKey(long ownerId) {
        return "item-owner:" + ownerId;
    }

    private static Long idOf(Object raw) {
        return raw instanceof Long || raw instanceof Integer || raw instanceof Short ? ((Number) raw).longValue() : null;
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
        writeUpdates(); // the rows read again below must be as they are here
        for (ItemRow c : repo.lockChildrenDeletedIn(id, deletedIn.get())) { // the children that went with it
            rows.put(c.id, c);
            undelete(c);
        }
    }

    /** Checks one create and queues its row; {@link #flush} writes it and fills in {@link #created}. */
    private void create(int index, NewItem n) {
        UserPrincipal u = person();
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
        r.createdBy = actor;
        r.updatedBy = actor;
        r.updatedAt = now;
        Map<String, Object> values = n.values();
        boolean noBiz = false;
        if (parent != null) { // a child always takes its parent's 업무; a biz value in the create is ignored
            r.parentId = parent.id;
            r.bizId = parent.bizId;
        } else if (Cells.text(values.get(Core.BIZ.address)) != null) {
            try {
                r.bizId = (Long) cells.value(type, null, null, FieldAddress.BIZ, Core.BIZ.address, values.get(Core.BIZ.address));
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
        if (type.hasWorkflow()) r.status = type.defaultStatuses().getFirst();
        else if (!t.statuses().isEmpty()) r.status = t.statuses().getFirst();
        String code = null;
        LiveCodes taken = liveCodes(type, r.parentId);
        if (Cells.text(values.get(Core.CODE.address)) != null) {
            try {
                code = (String) cells.value(type, r.bizId, null, FieldAddress.CODE, Core.CODE.address, values.get(Core.CODE.address));
            } catch (FieldValueException e) {
                reject(index, null, Core.CODE.address, e.code(), e.getMessage());
                return;
            }
            if (!taken.knows(code)) ask(taken, type, r.parentId, List.of(code));
            if (taken.taken(code)) {
                reject(index, null, Core.CODE.address, "DUPLICATE_CODE", duplicate(code));
                return;
            }
        }
        List<Rejection> cellErrors = new ArrayList<>(); // reported only when the row is created
        for (Map.Entry<String, Object> v : values.entrySet()) {
            String field = v.getKey();
            if (Core.CODE.address.equals(field) || Core.BIZ.address.equals(field)) continue;
            FieldAddress a = FieldAddress.parse(field);
            if (a != null && a.belonging()) continue;
            try {
                Object value = cells.value(type, r.bizId, null, a, field, v.getValue());
                if (a.core() == Core.STATUS && type.hasWorkflow() && !cells.same(r.status, value)) {
                    cellErrors.add(new Rejection(index, null, field, ItemService.STATUS_READ_ONLY, ItemService.STATUS_BY_FLOW)); // created at 작성중 all the same
                } else if (a.core() == Core.STATUS && !permissions.canMoveStatus(u, type, r.bizId, r.status, (String) value)) {
                    cellErrors.add(new Rejection(index, null, field, "FORBIDDEN", Permissions.SIGN_OFF)); // created at 작성중 all the same
                } else {
                    r.set(a, value);
                }
            } catch (FieldValueException e) {
                cellErrors.add(new Rejection(index, null, field, e.code(), e.getMessage()));
            }
        }
        if (!t.statuses().isEmpty()) { // a new row into 작성완료 needs it written in full (it has no document yet)
            Optional<Transitions.Refusal> no = Transitions.refusal(type, null, r.status, t.fields(), r.fields.keySet(), true, null);
            if (no.isPresent()) {
                r.status = t.statuses().getFirst();
                cellErrors.add(new Rejection(index, null, Core.STATUS.address, no.get().code(), no.get().message()));
            }
        }
        if (values.containsKey(Core.OWNER_ITEM.address) || values.containsKey(Core.OWNER_PART.address) || values.containsKey(Core.OWNER_SEQ.address)) {
            belongNew(index, r, values, cellErrors);
        }
        // F15: a row someone makes is theirs to look after until handed on; a 현업 요구사항's is the BA's who takes it up.
        if (!values.containsKey(Core.OWNER.address) && type != ItemType.BIZ_REQ && writer instanceof Writer.Person w && w.origin() == Origin.USER) {
            r.ownerIds = List.of(actor);
        }
        Long parentId = r.parentId;
        r.code = code != null ? code : numbering.next(type, c -> automaticTaken(taken, type, parentId, c));
        r.sortKey = newSortKey(type, r.parentId, n.afterId());
        taken.add(r.code);
        pending.add(new Pending(index, r, SearchText.of(r.dto(), t, alias(r)), cellErrors, null));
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
            v = cells.value(r.type, r.bizId, r.id, a, e.field(), e.value());
        } catch (FieldValueException ex) {
            reject(null, r.id, e.field(), ex.code(), ex.getMessage());
            return;
        }
        if (cells.same(r.get(a), v)) return;
        if (a.belonging()) {
            belong(r, a, e.field(), (Long) v);
            return;
        }
        if (a.core() == Core.STATUS && r.type.hasWorkflow() && writer instanceof Writer.Person) {
            reject(null, r.id, e.field(), ItemService.STATUS_READ_ONLY, ItemService.STATUS_BY_FLOW);
            return;
        }
        if (a.core() == Core.STATUS && writer instanceof Writer.Person p && !permissions.canMoveStatus(p.user(), r.type, r.bizId, r.status, (String) v)) {
            reject(null, r.id, e.field(), "FORBIDDEN", Permissions.SIGN_OFF);
            return;
        }
        if (a.core() == Core.STATUS && writer instanceof Writer.Person p) {
            String from = (String) r.get(a);
            Optional<Transitions.Refusal> no = Transitions.refusal(r.type, from, (String) v, cells.template(r.type, r.bizId).fields(),
                    r.fields.keySet(), r.type.body() == ItemType.Body.DOCUMENT && !documented(r.id), e.reason());
            if (no.isPresent()) {
                reject(null, r.id, e.field(), no.get().code(), no.get().message());
                return;
            }
            if (Transitions.posts(r.type, from, (String) v)) reasons.add(new ReasonGiven(p.user(), r.id, Transitions.comment(r.type, e.reason())));
        }
        // Moving an item to another 업무 needs the right to edit it there as well.
        if (a.core() == Core.BIZ && !permissions.canEdit(person(), r.type, (Long) v, r.createdBy)) {
            reject(null, r.id, e.field(), "FORBIDDEN", FORBIDDEN);
            return;
        }
        boolean codeFree = a.core() != Core.CODE || !repo.codeTaken(projectId, r.type, r.parentId, (String) v, r.id);
        if (!codeFree || !write(r, a, v)) {
            reject(null, r.id, e.field(), "DUPLICATE_CODE", duplicate((String) v));
            return;
        }
        if (a.core() == Core.BIZ && PARENT_TYPES.contains(r.type)) {
            for (ItemRow c : lockChildren(r.id)) {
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
        repo.setSortKey(r.id, r.sortKey, actor, now);
        touch(r);
        record(r.id, "MOVE", null, old, r.sortKey);
        changed.add(r.id);
    }

    private void delete(long id) {
        ItemRow r = editable(id, true);
        if (r == null) return;
        if (!permissions.canRewrite(person(), r.type, r.bizId, r.createdBy, r.ownerIds)) {
            reject(null, id, null, "FORBIDDEN", Permissions.AS_WRITTEN);
            return;
        }
        if (r.deleted()) return;
        markDeleted(r);
        if (!PARENT_TYPES.contains(r.type)) return;
        for (ItemRow c : lockChildren(id)) {
            rows.put(c.id, c);
            if (!c.deleted()) markDeleted(c);
        }
    }

    // ---- 소속

    /** A create's 소속 and 화면 요소: a value refused leaves the row without it, as any refused cell of a create. */
    private void belongNew(int index, ItemRow r, Map<String, Object> values, List<Rejection> errors) {
        if (values.containsKey(Core.OWNER_SEQ.address)) {
            errors.add(new Rejection(index, null, Core.OWNER_SEQ.address, "READ_ONLY", "소속 번호는 소속을 정하면 저절로 매겨집니다."));
        }
        Long owner;
        try {
            owner = (Long) cells.value(r.type, r.bizId, null, OWNER_ITEM, Core.OWNER_ITEM.address, values.get(Core.OWNER_ITEM.address));
        } catch (FieldValueException e) {
            errors.add(new Rejection(index, null, Core.OWNER_ITEM.address, e.code(), e.getMessage()));
            return;
        }
        String no = ownerRefusal(r.type, owner);
        if (no != null) {
            errors.add(new Rejection(index, null, Core.OWNER_ITEM.address, INVALID_OWNER, no));
            return;
        }
        r.ownerItemId = owner;
        if (owner != null && r.type == ItemType.BA_REQ) r.ownerSeq = nextSeq(owner);
        if (!values.containsKey(Core.OWNER_PART.address)) return;
        Long part;
        try {
            part = (Long) cells.value(r.type, r.bizId, null, OWNER_PART, Core.OWNER_PART.address, values.get(Core.OWNER_PART.address));
        } catch (FieldValueException e) {
            errors.add(new Rejection(index, null, Core.OWNER_PART.address, e.code(), e.getMessage()));
            return;
        }
        String noPart = partRefusal(owner, part);
        if (noPart != null) errors.add(new Rejection(index, null, Core.OWNER_PART.address, INVALID_PART, noPart));
        else r.ownerPartId = part;
    }

    /**
     * An edit of the 소속 or the 화면 요소. A new 소속 gives a BA 요구사항 the next number under it (none without one), drops a
     * 화면 요소 that is not of it, and keeps the old alias in an EVENT row.
     */
    private void belong(ItemRow r, FieldAddress a, String field, Long id) {
        if (a.core() == Core.OWNER_PART) {
            String no = partRefusal(r.ownerItemId, id);
            if (no != null) reject(null, r.id, field, INVALID_PART, no);
            else write(r, a, id);
            return;
        }
        String no = ownerRefusal(r.type, id);
        if (no != null) {
            reject(null, r.id, field, INVALID_OWNER, no);
            return;
        }
        String before = alias(r);
        write(r, a, id);
        if (r.type == ItemType.BA_REQ) {
            Integer seq = id == null ? null : nextSeq(id);
            if (!Objects.equals(r.ownerSeq, seq)) write(r, OWNER_SEQ, seq);
        }
        if (r.ownerPartId != null && partRefusal(id, r.ownerPartId) != null) write(r, OWNER_PART, null);
        String after = alias(r);
        if (!Objects.equals(before, after)) record(r.id, "EVENT", HistoryEvent.Kind.ALIAS.field(), before, after);
    }

    /** Why the item may not be written under {@code ownerId}, or null when it may (null clears it: it is the 업무's). */
    private String ownerRefusal(ItemType type, Long ownerId) {
        if (ownerId == null) return null;
        if (!type.owned()) return "소속은 현업 요구사항과 BA 요구사항에만 정합니다.";
        ItemRepository.OwnerRow o = ownerRow(ownerId);
        if (o == null || o.projectId() != projectId || o.deleted() || !o.type().owns()) return "소속은 이 프로젝트의 화면이나 업무 규칙이어야 합니다.";
        return null;
    }

    /** Why {@code partId} may not be pinned under {@code ownerId}, or null when it may (null unpins it). */
    private String partRefusal(Long ownerId, Long partId) {
        if (partId == null) return null;
        ItemRepository.OwnerRow owner = ownerId == null ? null : ownerRow(ownerId);
        if (owner == null || owner.type() != ItemType.SCREEN) return "화면 요소는 소속이 화면일 때만 고릅니다.";
        ItemRepository.OwnerRow p = ownerRow(partId);
        if (p == null || p.deleted() || p.type() != ItemType.SCREEN_IO || !ownerId.equals(p.parentId())) {
            return "화면 요소는 소속 화면의 IO 항목이어야 합니다.";
        }
        return null;
    }

    private ItemRepository.OwnerRow ownerRow(long id) {
        if (!owners.containsKey(id)) {
            List<ItemRepository.OwnerRow> found = repo.ownerRows(List.of(id));
            owners.put(id, found.isEmpty() ? null : found.getFirst());
        }
        return owners.get(id);
    }

    /**
     * The next number under the 소속: one more than the highest it has given. The batch holds the 소속's lock (taken with
     * the lists' in {@link #lock}; taking it again is a no-op).
     */
    private int nextSeq(long ownerId) {
        Integer last = lastSeqs.get(ownerId);
        if (last == null) {
            repo.lockList(ownerKey(ownerId));
            last = repo.lastOwnerSeq(ownerId);
        }
        lastSeqs.put(ownerId, last + 1);
        return last + 1;
    }

    /** A numbered 명세's alias; null without one. */
    private String alias(ItemRow r) {
        if (r.ownerItemId == null || r.ownerSeq == null) return null;
        ItemRepository.OwnerRow o = ownerRow(r.ownerItemId);
        return o == null ? null : Alias.of(o.code(), r.ownerSeq);
    }

    // ---- writes

    /**
     * One cell: a code change to the database at once, inside a savepoint (the unique index may refuse it: then false);
     * any other cell waits in {@link #updates}.
     */
    private boolean write(ItemRow r, FieldAddress a, Object v) {
        Object old = r.get(a);
        if (a.core() == Core.CODE) writeUpdates(); // so the search text written here is not overwritten by an older one
        r.set(a, v);
        String search = SearchText.of(r.dto(), cells.template(r.type, r.bizId), alias(r));
        if (a.core() == Core.CODE) {
            if (!inSavepoint(() -> repo.setCore(r.id, Core.CODE, r.code, search, actor, now))) {
                r.set(a, old);
                return false;
            }
        } else {
            Update w = updates.computeIfAbsent(r.id, id -> new Update(r));
            if (a.isField()) w.keys.add(a.key());
            else w.columns.add(a.core());
            w.cells++;
            w.searchText = search;
        }
        touch(r);
        record(r.id, "UPDATE", a.text(), old, r.get(a));
        if (!r.deleted()) changed.add(r.id);
        return true;
    }

    private boolean undelete(ItemRow r) {
        if (repo.codeTaken(projectId, r.type, r.parentId, r.code, r.id) || !inSavepoint(() -> repo.setDeleted(r.id, null, actor, now))) {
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
            repo.setSortKey(r.id, r.sortKey, actor, now);
            touch(r);
            record(r.id, "MOVE", null, old, r.sortKey);
        }
        return true;
    }

    private void markDeleted(ItemRow r) {
        repo.setDeleted(r.id, now, actor, now);
        r.deletedAt = now;
        touch(r);
        record(r.id, "DELETE", null, null, null);
        changed.remove(r.id);
        deleted.add(r.id);
    }

    /** Writes the waiting cells, a few statements for any number of rows (see {@link ItemRepository#updateCells}). */
    private void writeUpdates() {
        if (updates.isEmpty()) return;
        Phase was = enter(Phase.UPDATES);
        List<ItemRepository.CellWrites> writes = new ArrayList<>(updates.size());
        for (Update w : updates.values()) writes.add(new ItemRepository.CellWrites(w.row, w.columns, w.keys, w.cells, w.searchText));
        updates.clear();
        repo.updateCells(writes, actor, now);
        enter(was);
    }

    /** The children of the item, locked, as the database has them: cells still waiting are written first. */
    private List<ItemRow> lockChildren(long parentId) {
        writeUpdates();
        return repo.lockChildren(parentId);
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

    /**
     * The locked row the user may change (deleted ones only when {@code deletedOk}), or null after recording why not. With
     * a {@code field}, the user must also be allowed that cell ({@link Permissions#canEditCell}). The flow writes status
     * cells of the types with a workflow and nothing else.
     */
    private ItemRow editable(long id, String field, boolean deletedOk) {
        ItemRow r = rows.get(id);
        if (r == null || (r.deleted() && !deletedOk)) {
            reject(null, id, field, "NOT_FOUND", NOT_FOUND);
            return null;
        }
        if (writer instanceof Writer.Flow) {
            if (!Core.STATUS.address.equals(field) || r.type.kind() == ItemType.Kind.CHILD) throw new IllegalStateException("the flow writes status cells only");
            return r;
        }
        UserPrincipal u = person();
        if (!permissions.canEdit(u, r.type, r.bizId, r.createdBy)) {
            reject(null, id, field, "FORBIDDEN", FORBIDDEN);
            return null;
        }
        if (field != null && !permissions.canEditCell(u, r.type, r.bizId, r.createdBy, r.ownerIds, field)) {
            reject(null, id, field, "FORBIDDEN", Permissions.AS_WRITTEN);
            return null;
        }
        if (!Core.STATUS.address.equals(field) && !permissions.canChangeSignedOff(u, r.type, r.bizId, r.status)) {
            reject(null, id, field, "FORBIDDEN", Permissions.SIGNED_OFF);
            return null;
        }
        return r;
    }

    private ItemRow editable(long id, boolean deletedOk) {
        return editable(id, null, deletedOk);
    }

    /**
     * After {@code afterId} (creates sharing it follow each other in batch order), else after the list's last key. The
     * key goes before whichever comes first after the place: the row the list had there (read once per anchor), or a key
     * this batch gave. The batch holds the list's lock, so nothing else lands between an anchor and that row.
     */
    private String newSortKey(ItemType type, Long parentId, Long afterId) {
        String list = listKey(type, parentId);
        String last = lastKey(list, type, parentId);
        TreeSet<String> given = batchKeys.computeIfAbsent(list, k -> new TreeSet<>());
        String key = null;
        if (afterId != null) {
            Anchor anchor = anchor(list, type, parentId, afterId);
            if (anchor != null) {
                String lo = lastAfter.getOrDefault(afterId, anchor.key());
                key = SortKeys.between(lo, first(anchor.next(), given.higher(lo)));
                lastAfter.put(afterId, key);
            }
        }
        if (key == null) key = SortKeys.between(last, null);
        if (last == null || key.compareTo(last) > 0) lastKeys.put(list, key);
        given.add(key);
        return key;
    }

    /** The smaller key; null is the open end. */
    private static String first(String a, String b) {
        return a == null ? b : b == null || a.compareTo(b) < 0 ? a : b;
    }

    /**
     * A live item's key in the list and the list's next key after it, read once; null when the list has no such live item.
     * An item not found may be a create still waiting, so those are written and it is looked for again.
     */
    private Anchor anchor(String list, ItemType type, Long parentId, long afterId) {
        String at = list + "@" + afterId;
        if (!anchors.containsKey(at)) {
            Phase was = enter(Phase.LIST_READS);
            Optional<String> key = repo.liveSortKey(projectId, type, parentId, afterId);
            if (key.isEmpty() && !pending.isEmpty()) {
                flush();
                key = repo.liveSortKey(projectId, type, parentId, afterId);
            }
            anchors.put(at, key.map(k -> new Anchor(k, repo.nextSortKey(projectId, type, parentId, k, 0))).orElse(null));
            enter(was);
        }
        return anchors.get(at);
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

    /** A code's uniqueness scope (see {@link ItemRepository#codeTaken}): the type for top-level items, the parent for children. */
    private static String scope(ItemType type, Long parentId) {
        return parentId == null ? type.name() : "#" + parentId;
    }

    /** How many creates each code scope gets, how many of them with an automatic code, and the codes the others bring. */
    private void count(List<NewItem> creates) {
        for (NewItem n : creates) {
            if (n.type() == null) continue;
            String scope = scope(n.type(), n.type().kind() == ItemType.Kind.CHILD ? n.parentId() : null);
            createsIn.merge(scope, 1, Integer::sum);
            String code = Cells.text(n.values().get(Core.CODE.address));
            if (code == null) automaticIn.merge(scope, 1, Integer::sum);
            else typedIn.computeIfAbsent(scope, k -> new ArrayList<>()).add(code);
        }
    }

    /**
     * The live codes a create's code must not repeat. With up to {@link #PROBE_CREATES} creates in the scope, the codes
     * they bring and the automatic codes they would get next are looked up in one probe; with more, every live code of the
     * scope is read. Either way once per scope; creates add theirs.
     */
    private LiveCodes liveCodes(ItemType type, Long parentId) {
        String scope = scope(type, parentId);
        LiveCodes codes = liveCodes.get(scope);
        if (codes == null) {
            Phase was = enter(Phase.LIST_READS);
            if (createsIn.getOrDefault(scope, 0) > PROBE_CREATES) {
                codes = LiveCodes.all(repo.liveCodes(projectId, type, parentId));
            } else {
                int automatic = automaticIn.getOrDefault(scope, 0);
                codes = LiveCodes.probed(automatic + PROBE_AHEAD);
                List<String> ask = new ArrayList<>(typedIn.getOrDefault(scope, List.of()));
                if (automatic > 0) ask.addAll(automaticCodes(type, numbering.peek(type), codes.widen()));
                ask(codes, type, parentId, ask);
            }
            liveCodes.put(scope, codes);
            enter(was);
        }
        return codes;
    }

    /** Whether an automatic code is taken; one not looked up yet is, with the ones after it (twice as many each time). */
    private boolean automaticTaken(LiveCodes codes, ItemType type, Long parentId, String code) {
        if (!codes.knows(code)) ask(codes, type, parentId, automaticCodes(type, CodeGenerator.value(type, code), codes.widen()));
        return codes.taken(code);
    }

    private static List<String> automaticCodes(ItemType type, long from, int n) {
        List<String> out = new ArrayList<>(n);
        for (long v = from; v < from + n; v++) out.add(CodeGenerator.code(type, v));
        return out;
    }

    private void ask(LiveCodes codes, ItemType type, Long parentId, List<String> ask) {
        if (ask.isEmpty()) return;
        Phase was = enter(Phase.LIST_READS);
        codes.answered(ask, repo.liveCodesAmong(projectId, type, parentId, ask));
        enter(was);
    }

    private Long defaultBiz() {
        if (defaultBiz == null) defaultBiz = Optional.ofNullable(repo.defaultBiz(actor, projectId));
        return defaultBiz.orElse(null);
    }

    /**
     * The edits in their order, but each status cell that moves into a done status (작성완료) after every other cell: a
     * row filled and moved there in one batch (a pasted row, an imported one) is checked as it stands once filled,
     * whatever the column order, and against the template of the 업무 it moves to. Every other cell lands in its order.
     */
    private static List<FieldEdit> statusLast(List<FieldEdit> edits) {
        if (edits.stream().noneMatch(BatchRun::intoDone)) return edits;
        List<FieldEdit> out = new ArrayList<>(edits.size());
        for (FieldEdit e : edits) if (!intoDone(e)) out.add(e);
        for (FieldEdit e : edits) if (intoDone(e)) out.add(e);
        return out;
    }

    private static final Set<String> DONE = Arrays.stream(ItemType.values()).map(ItemType::done).filter(Objects::nonNull)
            .collect(Collectors.toUnmodifiableSet());

    private static boolean intoDone(FieldEdit e) {
        return Core.STATUS.address.equals(e.field()) && e.value() instanceof String v && DONE.contains(v);
    }

    /** Whether the row's document has text; read once for every row of the batch whose document is its content. */
    private boolean documented(long id) {
        if (documented == null) {
            Set<Long> ids = new TreeSet<>();
            for (ItemRow r : rows.values()) if (r.type.body() == ItemType.Body.DOCUMENT) ids.add(r.id);
            documented = repo.documentsWritten(ids);
        }
        return documented.contains(id);
    }

    /** The person a batch writes as; only the flow writes without one, and it writes status cells alone. */
    private UserPrincipal person() {
        if (writer instanceof Writer.Person p) return p.user();
        throw new IllegalStateException("the flow writes workflow statuses only");
    }

    private void touch(ItemRow r) {
        r.version++;
        r.updatedBy = actor;
        r.updatedAt = now;
    }

    /** A person's own change has no cause; the flow's status rows carry the one it gave each item, an analysis run's its run. */
    private void record(long itemId, String op, String field, Object oldValue, Object newValue) {
        String cause = writer instanceof Writer.Flow f ? f.causes().get(itemId) : writer instanceof Writer.Person p ? p.cause() : null;
        record(itemId, op, field, oldValue, newValue, cause);
    }

    private void record(long itemId, String op, String field, Object oldValue, Object newValue, String cause) {
        history.add(new HistoryRow(itemId, op, field, oldValue, newValue, cause));
    }

    /**
     * One person's edits of one field within this are one edit: one history row, and one change told. The detail saves
     * the body after each pause in typing.
     */
    static final java.time.Duration EDIT_WINDOW = java.time.Duration.ofMinutes(10);

    /**
     * The items whose one history row of this try, a person's UPDATE of a content field, goes on with the item's last row:
     * the same person's UPDATE of that field with no cause, written less than {@link #EDIT_WINDOW} ago. That row takes the
     * new value and keeps its old value and time, or goes when the value is back to its old one.
     */
    private Set<Long> continueEdits() {
        if (!(writer instanceof Writer.Person p && p.continues())) return Set.of();
        Map<Long, HistoryRow> only = new LinkedHashMap<>();
        Set<Long> several = new HashSet<>();
        for (HistoryRow h : history) {
            if (only.putIfAbsent(h.itemId(), h) != null) several.add(h.itemId());
        }
        several.forEach(only::remove);
        only.values().removeIf(h -> !h.op().equals("UPDATE") || h.cause() != null
                || FieldAddress.parse(h.field()).changeKind() != FieldAddress.ChangeKind.CONTENT);
        if (only.isEmpty()) return Set.of();
        Set<Long> continued = new HashSet<>();
        Instant since = now.minus(EDIT_WINDOW);
        for (ItemRepository.LastEdit last : repo.lastHistory(only.keySet())) {
            HistoryRow h = only.get(last.itemId());
            if (!last.op().equals("UPDATE") || last.changedBy() != actor || last.cause() != null || !h.field().equals(last.field())
                    || !last.changedAt().isAfter(since)) continue;
            if (Objects.equals(last.oldValue(), h.newValue())) repo.dropHistory(last.id());
            else repo.continueHistory(last.id(), batchId, h.newValue());
            continued.add(last.itemId());
        }
        return continued;
    }

    /**
     * What this try's history rows tell the reactors, in their order: a content change once per item, each status change,
     * each owner someone else was made (by a create too), each delete and restore. Moves and placement changes tell them
     * nothing. A content change that {@code continued} an edit says so.
     */
    private List<Change> historyChanges(Set<Long> continued) {
        List<Change> out = new ArrayList<>();
        Set<Long> content = new HashSet<>();
        // an import's changes raise no 영향확인 and tell no one (Lanes), so nothing reads what they did
        Map<Long, Summary> said = writer.origin() == Origin.IMPORT ? Map.of() : Summaries.of(history, rows, cells::template);
        for (HistoryRow h : history) {
            ItemRow r = rows.get(h.itemId());
            switch (h.op()) {
                case "CREATE" -> assigned(out, r, null, ((Map<?, ?>) h.newValue()).get(Core.OWNER.address));
                case "UPDATE" -> {
                    switch (FieldAddress.parse(h.field()).changeKind()) {
                        case CONTENT -> {
                            if (content.add(r.id)) out.add(new Change.Content(r.id, r.type, r.parentId, continued.contains(r.id), said.get(r.id)));
                        }
                        case STATUS -> out.add(new Change.Status(r.id, r.type, (String) h.oldValue(), (String) h.newValue(),
                                h.cause() != null && h.cause().startsWith("AUTO:") ? h.cause() : null));
                        case OWNER -> assigned(out, r, h.oldValue(), h.newValue());
                        case PLACEMENT -> { }
                    }
                }
                case "DELETE" -> out.add(new Change.Deleted(r.id, r.type, r.parentId, said.get(r.id)));
                case "RESTORE" -> out.add(new Change.Restored(r.id, r.type));
                default -> { }
            }
        }
        return out;
    }

    /**
     * The rich text fields this try wrote, each from its value before the batch to its last: their #item rows become
     * what the last value names ({@link MentionIndex}, one call for the batch), and the people its @chips name that the
     * value before did not are told ({@link Change.Mentioned}). A field whose values name no item touches no row.
     */
    private List<Change> mentions() {
        Map<List<Object>, Object[]> written = new LinkedHashMap<>(); // (item, key) -> {before, after}
        for (HistoryRow h : history) {
            if (h.op().equals("CREATE")) {
                ((Map<?, ?>) h.newValue()).forEach((k, v) -> {
                    String field = (String) k;
                    if (field.startsWith(FieldAddress.FIELDS_PREFIX) && RichText.isRich(v)) {
                        written.put(List.of(h.itemId(), field.substring(FieldAddress.FIELDS_PREFIX.length())), new Object[] {null, v});
                    }
                });
            } else if (h.op().equals("UPDATE") && (RichText.isRich(h.oldValue()) || RichText.isRich(h.newValue()))) {
                FieldAddress a = FieldAddress.parse(h.field());
                if (!a.isField()) continue;
                written.merge(List.of(h.itemId(), a.key()), new Object[] {h.oldValue(), h.newValue()}, (first, last) -> new Object[] {first[0], last[1]});
            }
        }
        List<MentionIndex.Field> rows = new ArrayList<>();
        List<Change> out = new ArrayList<>();
        written.forEach((at, values) -> {
            long itemId = (Long) at.get(0);
            String key = (String) at.get(1);
            RichText.Mentioned before = RichText.mentions(values[0]);
            RichText.Mentioned after = RichText.mentions(values[1]);
            if (!before.items().isEmpty() || !after.items().isEmpty()) rows.add(new MentionIndex.Field(itemId, key, after.items()));
            List<Long> named = after.users().stream().filter(u -> !before.users().contains(u)).toList();
            if (!named.isEmpty()) out.add(new Change.Mentioned(itemId, key, named));
        });
        mentionIndex.replace(rows);
        return out;
    }

    /** Each 담당자 named in {@code after} and not in {@code before}, someone other than the actor, is told. */
    private void assigned(List<Change> out, ItemRow r, Object before, Object after) {
        List<Long> had = ItemRow.ids(before);
        for (long id : ItemRow.ids(after)) if (id != actor && !had.contains(id)) out.add(new Change.Assigned(r.id, r.type, id));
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
