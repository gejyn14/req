package req.link;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserPrincipal;
import req.change.Origin;
import req.common.ApiException;
import req.common.Josa;
import req.item.ItemLabel;
import req.link.LinkRepository.Endpoint;
import req.link.LinkRepository.Held;
import req.link.LinkRepository.Named;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * Links as cell values (F22), the one rule the list's link columns, the Excel import and 현행 분석 import share. A cell of
 * a link column holds the codes of the item's other ends of that column, and an edit of it is the whole set: codes added
 * are linked, codes gone are unlinked. A cell with a code that names nothing it may hold, or a change its user may not
 * make, changes nothing and says why; the other cells of the request go ahead.
 *
 * <p>Every request is planned set-wise: one read resolves every code (live items of the project), one read gives the
 * cells' links, and each cell is diffed against a running state of the links, so two cells that touch one link (an ERD
 * 관계 from both ends, an RFP 요구사항 moved between two goals) agree. {@link #apply} locks every end in ascending id order
 * first, as {@link LinkService} does, plans under the locks, and writes through {@link LinkService#write}: history,
 * change log (영향확인, notifications) and the list event as for a link made in the 연결 탭.
 */
@Service
public class LinkCells {

    /** Codes are separated by commas, semicolons, line breaks, spaces and tabs, and by the full-width ， 、 and ；. */
    private static final Pattern SEPARATORS = Pattern.compile("[,;\\s，、；]+");
    private static final String NOT_FOUND = "항목을 찾을 수 없습니다.";

    /** One cell: the item ({@code itemId} null: one an import is about to make, of {@code type}), the column key, its text. */
    public record Cell(Long itemId, ItemType type, String column, String text) {}

    /** A cell by the ids of other ends to link back (되돌리기): nothing is removed. */
    public record IdCell(long itemId, String column, List<Long> ids) {}

    public record Refusal(String code, String message) {}

    /**
     * What one cell changes. {@code before} and {@code now}: the other ends the cell holds before and after it (the same,
     * when refused); a refused cell adds and removes nothing.
     */
    public record Diff(Long itemId, String column, List<ItemLabel> before, List<ItemLabel> now, List<ItemLabel> added, List<ItemLabel> removed,
            Refusal refusal) {}

    /** What {@link #apply} did: each cell, and the links written with their ends' labels (the list event's). */
    public record Applied(List<Diff> cells, List<LinkView> added, List<LinkView> removed, List<ItemLabel> ends) {}

    private final LinkRepository repo;
    private final LinkService links;
    private final TransactionTemplate tx;

    public LinkCells(LinkRepository repo, LinkService links, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.links = links;
        this.tx = new TransactionTemplate(txManager);
    }

    /** The codes of a cell's text, each once, in the order written. */
    public static List<String> parse(String text) {
        if (text == null) return List.of();
        Set<String> out = new LinkedHashSet<>();
        for (String s : SEPARATORS.split(text.strip())) if (!s.isEmpty()) out.add(s);
        return List.copyOf(out);
    }

    /** What the cells would change; writes nothing. */
    public List<Diff> plan(UserPrincipal u, long projectId, List<Cell> cells) {
        return run(u, projectId, wants(cells), false, null, Origin.USER).cells();
    }

    /** Changes the cells' links, in one transaction (the caller's when it has one). Every cell names an existing item. */
    public Applied apply(UserPrincipal u, long projectId, List<Cell> cells) {
        return apply(u, projectId, cells, null, Origin.USER);
    }

    /**
     * {@link #apply} by a 현행 분석 run: its history rows carry {@code cause}, its change is an import's (no 영향확인, no
     * bell).
     */
    public Applied applyImport(UserPrincipal u, long projectId, List<Cell> cells, String cause) {
        return apply(u, projectId, cells, cause, Origin.IMPORT);
    }

    private Applied apply(UserPrincipal u, long projectId, List<Cell> cells, String cause, Origin origin) {
        List<Want> wants = wants(cells);
        for (Want w : wants) if (w.itemId() == null) throw new IllegalArgumentException("apply: a cell of an item not made yet");
        return tx.execute(s -> run(u, projectId, wants, true, cause, origin));
    }

    /** Links each cell's item to the ids again, as a cell edit would (rules, rights), never removing one. */
    public Applied restore(UserPrincipal u, long projectId, List<IdCell> cells) {
        List<Want> wants = new ArrayList<>();
        for (IdCell c : cells) wants.add(new Want(c.itemId(), null, column(c.column()), List.of(), List.copyOf(new LinkedHashSet<>(c.ids())), true));
        return tx.execute(s -> run(u, projectId, wants, true, null, Origin.USER));
    }

    // ---- planning

    /** One cell to plan: by codes, or (restore) by ids and add only. */
    private record Want(Long itemId, ItemType type, LinkColumn column, List<String> codes, List<Long> ids, boolean addOnly) {
        String key() {
            return column.key();
        }
    }

    private static List<Want> wants(List<Cell> cells) {
        List<Want> out = new ArrayList<>();
        for (Cell c : cells) {
            if (c.itemId() == null && c.type() == null) throw new IllegalArgumentException("a cell of a new item needs its type");
            out.add(new Want(c.itemId(), c.type(), column(c.column()), parse(c.text()), List.of(), false));
        }
        return out;
    }

    private static LinkColumn column(String key) {
        LinkColumn c = LinkColumn.parse(key);
        if (c == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_COLUMN", "연결 열이 아닙니다: " + key);
        return c;
    }

    private Applied run(UserPrincipal u, long projectId, List<Want> wants, boolean write, String cause, Origin origin) {
        Set<Long> cellIds = new TreeSet<>();
        Set<String> codes = new LinkedHashSet<>();
        Set<Long> ids = new LinkedHashSet<>();
        Set<LinkType> types = new LinkedHashSet<>();
        Set<LinkType> capped = new HashSet<>();
        for (Want w : wants) {
            if (w.itemId() != null) cellIds.add(w.itemId());
            codes.addAll(w.codes());
            ids.addAll(w.ids());
            types.add(w.column().type());
            if (w.column().type().maxIncomingPerTarget() != null) capped.add(w.column().type());
        }
        Map<String, List<Named>> byCode = new HashMap<>();
        for (Named n : repo.liveByCode(projectId, codes)) byCode.computeIfAbsent(n.code(), k -> new ArrayList<>()).add(n);
        Map<Long, Named> byId = new HashMap<>();
        for (Named n : repo.liveByIds(projectId, ids)) byId.put(n.id(), n);
        Set<String> unknown = codes.stream().filter(c -> !byCode.containsKey(c)).collect(Collectors.toCollection(LinkedHashSet::new));
        Set<String> deleted = new HashSet<>(repo.deletedCodes(projectId, unknown));

        // An RFP 요구사항 a cell adds may be another goal's already: the links to the candidates come too.
        Set<Long> touched = new TreeSet<>(cellIds);
        if (!capped.isEmpty()) {
            byCode.values().forEach(l -> l.forEach(n -> touched.add(n.id())));
            touched.addAll(byId.keySet());
        }
        List<Held> held = repo.held(touched, types);
        Set<Long> all = new TreeSet<>(cellIds);
        byCode.values().forEach(l -> l.forEach(n -> all.add(n.id())));
        all.addAll(byId.keySet());
        for (Held h : held) {
            all.add(h.fromId());
            all.add(h.toId());
        }
        Map<Long, Endpoint> ends = new HashMap<>();
        for (Endpoint e : write ? repo.lockItems(all) : repo.endpoints(all)) ends.put(e.id(), e);
        if (write) {
            held = repo.held(touched, types); // under the locks: what a cell is diffed against
            Set<Long> missing = new TreeSet<>();
            for (Held h : held) for (long id : List.of(h.fromId(), h.toId())) if (!ends.containsKey(id)) missing.add(id);
            for (Endpoint e : repo.endpoints(missing)) ends.put(e.id(), e);
        }

        State state = new State(held);
        List<Diff> diffs = new ArrayList<>();
        for (int i = 0; i < wants.size(); i++) {
            Want w = wants.get(i);
            diffs.add(cell(u, projectId, w, w.itemId() != null ? w.itemId() : -(i + 1L), ends, byCode, byId, deleted, state));
        }
        if (!write) return new Applied(diffs, List.of(), List.of(), List.of());

        List<Long> removeIds = new ArrayList<>();
        List<LinkService.Write> removes = new ArrayList<>(), adds = new ArrayList<>();
        for (Lnk l : state.removedExisting) {
            removeIds.add(l.id);
            removes.add(l.write());
        }
        for (Lnk l : state.added) if (!l.removed) adds.add(l.write());
        LinkService.Written done = links.write(u, projectId, removeIds, removes, adds, cause, origin);
        return new Applied(diffs, done.added(), done.removed(), done.ends());
    }

    private Diff cell(UserPrincipal u, long projectId, Want w, long key, Map<Long, Endpoint> ends, Map<String, List<Named>> byCode,
            Map<Long, Named> byId, Set<String> deleted, State state) {
        Endpoint item = w.itemId() == null ? null : ends.get(w.itemId());
        if (w.itemId() != null && (item == null || item.deleted() || item.projectId() != projectId)) {
            return refused(w, List.of(), "NOT_FOUND", NOT_FOUND);
        }
        ItemType type = item != null ? item.type() : w.type();
        LinkColumn col = w.column();
        if (!col.fits(type)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_COLUMN", type.label() + " 목록에는 " + col.label() + " 열이 없습니다.");
        }
        Set<ItemType> others = col.others(type);
        Map<Long, Lnk> current = state.of(key, col);
        List<ItemLabel> before = current.values().stream().map(l -> l.other(key).label()).toList();

        Map<Long, Named> want = new LinkedHashMap<>();
        for (String code : w.codes()) {
            List<Named> found = byCode.getOrDefault(code, List.of());
            if (found.isEmpty()) {
                return refused(w, before, deleted.contains(code) ? "DELETED" : "UNKNOWN_CODE",
                        Josa.topic(code) + (deleted.contains(code) ? " 삭제된 항목입니다." : " 이 프로젝트에 없습니다."));
            }
            List<Named> fit = found.stream().filter(n -> others.contains(n.type())).toList();
            if (fit.isEmpty()) return refused(w, before, "LINK_TYPE_MISMATCH", wrongType(code, found.getFirst().type(), col, others));
            Named pick = fit.size() == 1 ? fit.getFirst() : only(fit.stream().filter(n -> current.containsKey(n.id())).toList());
            if (pick == null) return refused(w, before, "AMBIGUOUS_CODE", Josa.topic(code) + " 여러 항목의 코드입니다. 연결 탭에서 고르세요.");
            if (pick.id() == key) return refused(w, before, "LINK_TYPE_MISMATCH", "자기 자신과는 연결할 수 없습니다.");
            want.put(pick.id(), pick);
        }
        for (long id : w.ids()) {
            Named n = byId.get(id);
            if (n == null) return refused(w, before, "NOT_FOUND", NOT_FOUND);
            if (!others.contains(n.type())) return refused(w, before, "LINK_TYPE_MISMATCH", wrongType(n.code(), n.type(), col, others));
            if (id == key) return refused(w, before, "LINK_TYPE_MISMATCH", "자기 자신과는 연결할 수 없습니다.");
            want.put(id, n);
        }

        List<Named> adds = want.values().stream().filter(n -> !current.containsKey(n.id())).toList();
        List<Lnk> removes = w.addOnly() ? List.of() : current.values().stream().filter(l -> !want.containsKey(l.other(key).id())).toList();
        boolean itemEditable = item == null || links.mayEdit(u, item);
        for (Named n : adds) {
            Endpoint other = ends.get(n.id());
            if (!itemEditable && (other == null || !links.mayEdit(u, other))) return refused(w, before, "FORBIDDEN", LinkService.NO_RIGHT);
        }
        for (Lnk l : removes) {
            Endpoint other = ends.get(l.other(key).id());
            if (!itemEditable && (other == null || !links.mayEdit(u, other))) return refused(w, before, "FORBIDDEN", LinkService.NO_RIGHT);
            if (!LinkService.mayRemove(u, l.createdBy)) {
                return refused(w, before, "FORBIDDEN", l.other(key).code() + " 연결은 다른 사람이 만들어 지울 수 없습니다. 이 업무의 BA에게 부탁하세요.");
            }
        }
        Integer max = col.type().maxIncomingPerTarget();
        if (max != null && !col.out() && want.size() > max) {
            return refused(w, before, "CARDINALITY", Josa.topic(col.label()) + (max == 1 ? " 하나만" : " " + max + "개까지만") + " 둘 수 있습니다.");
        }
        if (max != null && col.out()) {
            for (Named n : adds) {
                List<Lnk> into = state.into(n.id(), col.type());
                if (into.size() >= max) {
                    return refused(w, before, "CARDINALITY", n.code() + "에는 이미 " + Josa.subject(col.type().reverseLabel()) + " 있습니다: "
                            + into.getFirst().from.code() + ".");
                }
            }
        }

        removes.forEach(state::remove);
        Named self = item == null ? new Named(key, type, null, null) : new Named(item.id(), item.type(), item.code(), null);
        for (Named n : adds) state.add(col.out() || col.type().lateral() ? new Lnk(state.temp(), col.type(), self, n, u.id())
                : new Lnk(state.temp(), col.type(), n, self, u.id()));
        return new Diff(w.itemId(), w.key(), before, want.values().stream().map(Named::label).toList(), adds.stream().map(Named::label).toList(),
                removes.stream().map(l -> l.other(key).label()).toList(), null);
    }

    private static Named only(List<Named> l) {
        return l.size() == 1 ? l.getFirst() : null;
    }

    private static String wrongType(String code, ItemType found, LinkColumn col, Set<ItemType> others) {
        String head = Josa.topic(code) + " " + found.label() + "입니다. ";
        if (others.size() > 3) return head + col.label() + "에 넣을 수 없습니다.";
        return head + col.label() + "에는 " + others.stream().map(ItemType::label).collect(Collectors.joining(", ")) + "만 넣을 수 있습니다.";
    }

    private static Diff refused(Want w, List<ItemLabel> now, String code, String message) {
        return new Diff(w.itemId(), w.key(), now, now, List.of(), List.of(), new Refusal(code, message));
    }

    // ---- the running state of the links a request reads

    /** A link as the plan holds it: one read, or one this request adds (a negative id). */
    private static final class Lnk {
        final long id;
        final LinkType type;
        final Named from;
        final Named to;
        final long createdBy;
        final boolean fromLive;
        final boolean toLive;
        boolean removed;

        Lnk(long id, LinkType type, Named from, Named to, long createdBy) {
            this(id, type, from, to, createdBy, true, true);
        }

        Lnk(long id, LinkType type, Named from, Named to, long createdBy, boolean fromLive, boolean toLive) {
            this.id = id;
            this.type = type;
            this.from = from;
            this.to = to;
            this.createdBy = createdBy;
            this.fromLive = fromLive;
            this.toLive = toLive;
        }

        Named other(long item) {
            return from.id() == item ? to : from;
        }

        boolean otherLive(long item) {
            return from.id() == item ? toLive : fromLive;
        }

        LinkService.Write write() {
            return new LinkService.Write(type, from.id(), from.code(), to.id(), to.code());
        }
    }

    private static final class State {
        private final Map<Long, List<Lnk>> byEnd = new HashMap<>();
        final List<Lnk> removedExisting = new ArrayList<>();
        final List<Lnk> added = new ArrayList<>();
        private long nextTemp = -1;

        State(Collection<Held> held) {
            for (Held h : held) index(new Lnk(h.id(), h.type(), h.from(), h.to(), h.createdBy(), h.fromLive(), h.toLive()));
        }

        long temp() {
            return nextTemp--;
        }

        private void index(Lnk l) {
            byEnd.computeIfAbsent(l.from.id(), k -> new ArrayList<>()).add(l);
            if (l.to.id() != l.from.id()) byEnd.computeIfAbsent(l.to.id(), k -> new ArrayList<>()).add(l);
        }

        /** The item's links of the column whose other end is live, by that other end. */
        Map<Long, Lnk> of(long item, LinkColumn col) {
            Map<Long, Lnk> out = new LinkedHashMap<>();
            for (Lnk l : byEnd.getOrDefault(item, List.of())) {
                if (l.removed || l.type != col.type() || !l.otherLive(item)) continue;
                boolean mine = col.type().lateral() || (col.out() ? l.from.id() == item : l.to.id() == item);
                if (mine) out.putIfAbsent(l.other(item).id(), l);
            }
            return out;
        }

        /** The links of the type into the item. */
        List<Lnk> into(long item, LinkType type) {
            return byEnd.getOrDefault(item, List.of()).stream().filter(l -> !l.removed && l.type == type && l.to.id() == item).toList();
        }

        void remove(Lnk l) {
            l.removed = true;
            if (l.id > 0) removedExisting.add(l);
        }

        void add(Lnk l) {
            index(l);
            added.add(l);
        }
    }
}
