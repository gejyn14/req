package req.excel;

import java.math.BigDecimal;
import java.math.MathContext;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Predicate;
import org.springframework.http.HttpStatus;
import req.common.ApiException;
import req.excel.SheetReader.Grid;
import req.excel.SheetReader.GridRow;
import req.flow.Transitions;
import req.item.Batch;
import req.item.FieldEdit;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkCells;
import req.link.LinkColumn;
import req.meta.FieldType;
import req.meta.ItemType;
import req.project.Permissions;
import req.template.CoreContext;
import req.template.FieldCoercer;
import req.template.FieldDef;
import req.template.FieldValueException;
import req.template.ResolvedTemplate;
import req.template.RichText;

/**
 * The row rules: what each data row becomes, given the rows, the request and the list as it is. It reads and writes
 * nothing itself ({@link Context} answers its questions), so a preview and a commit plan alike.
 *
 * <ul>
 *   <li>A row with a blank code and a blank name is SKIP; so is one whose code or name contains {@code skipIfContains}.
 *   <li>A row matches by code within the type, and within its parent for a child type ({@code parent} is the parent's
 *       code; an unknown one is ERROR UNKNOWN_PARENT). A code twice in the file is ERROR DUPLICATE_CODE the second time.
 *   <li>A match is UPDATE (with {@code matchOnCode}) of the mapped targets whose cell is not blank, blank meaning no
 *       change; nothing to change is SKIP 변경 없음. No match is CREATE, or SKIP 목록에 없는 항목 without
 *       {@code createMissing}. Without {@code matchOnCode} a code already in the list is ERROR DUPLICATE_CODE.
 *   <li>Every value goes through {@link FieldCoercer}; one that does not fit, or a row the importer may not create or
 *       change (FORBIDDEN), makes the row ERROR, and an ERROR row changes nothing.
 *   <li>A link column ({@code link:<TYPE>:out|in}) is the item's whole set of that column's links, by the list's rule
 *       ({@link LinkCells}, asked once for every row): codes added are linked, codes gone unlinked, a blank cell is no
 *       change. A cell it refuses (an unknown code, a link the importer may not remove) makes the row ERROR. A row whose
 *       only change is its links is UPDATE.
 * </ul>
 */
final class ImportPlanner {

    static final String CREATE = "CREATE";
    static final String UPDATE = "UPDATE";
    static final String SKIP = "SKIP";
    static final String ERROR = "ERROR";
    static final String NAME_REQUIRED = "NAME_REQUIRED";
    static final String PARENT = "parent";
    static final String NOT_LISTED = "목록에 없는 항목";
    static final String UNCHANGED = "변경 없음";
    private static final Set<String> CORE = Set.of("code", "name", "biz", "system", "origin", "owner", "status");
    private static final String FIELDS = "fields.";
    private static final MathContext EXCEL_DIGITS = new MathContext(15);
    private static final FieldDef MARK = new FieldDef("mark", "표시", FieldType.BOOLEAN, Map.of(), false, null);
    private static final Object ABSENT = new Object();

    /** Names of what ids refer to, for display. */
    enum Ref { BIZ, SYSTEM, USER, ITEM }

    /** What the planner needs to know about the list and the importer. */
    interface Context {
        /** The template of the request's type under the 업무 (null: project-wide fields only). */
        ResolvedTemplate template(Long bizId);

        /** Name lookups (업무, 현행 시스템, users, items by code) and the type's statuses. */
        CoreContext lookups();

        /** The live items of the type (every child of a live parent, for a child type). */
        List<ItemDto> existing();

        /** The live items of the parent type (child types only). */
        List<ItemDto> parents();

        /** The 업무 a create without one gets (the batch's rule: the importer's first). */
        Long defaultBiz();

        boolean canCreate(Long bizId);

        /** Whether the importer may change the item while it is, or once it is moved, in {@code bizId}. */
        boolean canEdit(ItemDto item, Long bizId);

        /** Whether the importer may change this cell of the item (a BA keeps a 현업 요구사항 another user wrote as written). */
        boolean canEditCell(ItemDto item, String field);

        /** Whether the importer may change more than the status of the item at its sign-off status (Permissions#canChangeSignedOff). */
        boolean canChangeSignedOff(ItemDto item);

        /** Whether the importer may move an item of the 업무 from status {@code from} (null: a new one) to {@code to}. */
        boolean canMoveStatus(Long bizId, String from, String to);

        String name(Ref ref, long id);

        /** What the link cells would change, by the list's rule ({@link LinkCells#plan}); one call for the whole file. */
        List<LinkCells.Diff> links(List<LinkCells.Cell> cells);
    }

    /** The request's defaults, resolved and checked. */
    record Defaults(Long biz, Long system, String origin) {}

    /**
     * One link cell to write once the batch has run: of an item ({@code itemId}), or of the batch's create at
     * {@code create}; {@code row} is its preview row.
     */
    record LinkWrite(int row, Long itemId, Integer create, String column, String text) {}

    /**
     * The rows as the preview shows them, the batch that does the CREATE and UPDATE rows and the link cells that change
     * links; {@code notListed}: the rows left out while reading ({@link #keep()}), each a SKIP 목록에 없는 항목 counted in the
     * summary but not listed.
     */
    record Plan(List<ImportPreview.Row> rows, int notListed, Batch batch, Map<Integer, Integer> rowOfCreate, Map<Long, Integer> rowOfItem,
            List<LinkWrite> links) {

        ImportPreview preview() {
            return new ImportPreview(rows, summary(), notListed);
        }

        ImportPreview.Summary summary() {
            return ImportPlanner.summary(rows, notListed);
        }
    }

    /** One mapped column; {@code choice} is set for a mark column. */
    private record Column(int col, String choice) {}

    private final ImportRequest r;
    private final ItemType type;
    private final Context ctx;
    private final Defaults defaults;
    private final boolean child;
    /** Address ({@code code}, {@code fields.k}, {@code parent}, ...) to its columns, in mapping order. */
    private final Map<String, List<Column>> columns = new LinkedHashMap<>();
    private final Map<String, ItemDto> index = new HashMap<>();
    private final Set<String> ambiguous = new HashSet<>();
    private final Map<String, ItemDto> parentIndex = new HashMap<>();
    private final Set<String> ambiguousParents = new HashSet<>();
    private final Map<Long, ResolvedTemplate> templates = new HashMap<>();

    /** Checks the mapping against the type (400 INVALID_MAPPING or UNKNOWN_FIELD) and indexes the list. */
    ImportPlanner(ImportRequest r, Defaults defaults, Context ctx) {
        this.r = r;
        this.type = r.type();
        this.ctx = ctx;
        this.defaults = defaults;
        this.child = type.kind() == ItemType.Kind.CHILD;
        parseMapping();
        for (ItemDto it : ctx.existing()) put(index, ambiguous, scope(it.parentId()) + key(it.code()), it);
        if (child) for (ItemDto p : ctx.parents()) put(parentIndex, ambiguousParents, key(p.code()), p);
    }

    // ---- the mapping

    private void parseMapping() {
        if (r.mapping().isEmpty()) throw invalidMapping("가져올 열을 하나 이상 지정하세요.");
        Map<String, FieldDef> fields = new HashMap<>();
        Set<Long> bizes = new LinkedHashSet<>(java.util.Arrays.asList(null, defaults.biz(), ctx.defaultBiz()));
        for (Long b : bizes) for (FieldDef f : template(b).fields()) fields.putIfAbsent(f.key(), f);
        for (ColumnMap m : r.mapping()) {
            if (m.col() < 0 || m.col() > 16_383) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "열 번호가 올바르지 않습니다: " + m.col());
            String t = m.target() == null ? "" : m.target().strip();
            String address = t;
            String choice = null;
            int eq = t.indexOf('=');
            if (t.startsWith(FIELDS) && eq > 0) {
                address = t.substring(0, eq);
                choice = t.substring(eq + 1).strip();
            }
            if (address.equals(PARENT)) {
                if (!child) throw invalidMapping("상위 항목 열은 하위 목록에만 있습니다.");
            } else if (CORE.contains(address)) {
                if (child && address.equals("biz")) throw invalidMapping("하위 항목의 업무는 상위 항목을 따릅니다.");
                if (child && address.equals("status")) throw invalidMapping("하위 항목에는 상태가 없습니다.");
            } else if (LinkColumn.parse(address) != null) {
                if (!LinkColumn.parse(address).fits(type)) throw invalidMapping("이 목록에 없는 연결 열입니다: " + address);
            } else if (address.startsWith(FIELDS) && address.length() > FIELDS.length()) {
                FieldDef def = fields.get(address.substring(FIELDS.length()));
                if (def == null) throw unknownField("템플릿에 없는 칸입니다: " + address);
                if (choice != null && (def.type() != FieldType.MULTI_SELECT || !choices(def).contains(choice))) {
                    throw unknownField(def.label() + "에 없는 선택지입니다: " + choice);
                }
            } else {
                throw invalidMapping("알 수 없는 대상입니다: " + t);
            }
            List<Column> cols = columns.computeIfAbsent(address, k -> new ArrayList<>());
            Column c = new Column(m.col(), choice);
            if (cols.contains(c)) continue;
            boolean multi = address.startsWith(FIELDS) && fields.get(address.substring(FIELDS.length())).type() == FieldType.MULTI_SELECT;
            if (!cols.isEmpty() && !multi) throw invalidMapping("같은 대상에 열이 둘 이상입니다: " + address);
            cols.add(c);
        }
        if (child && !columns.containsKey(PARENT)) throw invalidMapping("상위 항목의 코드가 있는 열을 지정하세요.");
    }

    // ---- planning

    /**
     * Which rows are data rows, asked while reading so the others are neither kept nor counted against the row limit:
     * for 화면설명 that only updates, a row whose code column reads as a screen in the list (its sheets are forms, most
     * rows labels and text). Null: every non-blank row.
     */
    Predicate<Object[]> keep() {
        List<Column> code = columns.get("code");
        if (!ImportPresets.WINGS_SCREEN_INFO.equals(r.preset()) || r.createMissing() || child || code == null) return null;
        int col = code.get(0).col();
        String scope = scope(null);
        return cells -> {
            String t = CellText.text(col < cells.length ? cells[col] : null);
            return t != null && index.containsKey(scope + key(t));
        };
    }

    Plan plan(SheetReader.Rows read) {
        Map<String, String> seen = new HashMap<>();
        List<RowPlan> plans = new ArrayList<>();
        for (Grid g : read.grids()) for (GridRow row : g.rows()) plans.add(planRow(g, row, seen));
        planLinks(plans);
        List<ImportPreview.Row> rows = new ArrayList<>();
        List<NewItem> creates = new ArrayList<>();
        List<FieldEdit> edits = new ArrayList<>();
        Map<Integer, Integer> rowOfCreate = new HashMap<>();
        Map<Long, Integer> rowOfItem = new HashMap<>();
        List<LinkWrite> links = new ArrayList<>();
        for (RowPlan p : plans) {
            int at = rows.size();
            rows.add(p.row);
            Integer create = null;
            if (p.create != null) {
                create = creates.size();
                rowOfCreate.put(create, at);
                creates.add(p.create);
            }
            if (!p.edits.isEmpty()) edits.addAll(p.edits);
            if (p.item != null && (!p.edits.isEmpty() || !p.linkWrites.isEmpty())) rowOfItem.put(p.item.id(), at);
            for (var e : p.linkWrites.entrySet()) links.add(new LinkWrite(at, p.item == null ? null : p.item.id(), create, e.getKey(), e.getValue()));
        }
        return new Plan(rows, read.dropped(), new Batch(creates, edits, List.of(), List.of(), List.of()), rowOfCreate, rowOfItem, links);
    }

    private static final class RowPlan {
        ImportPreview.Row row;
        NewItem create;
        List<FieldEdit> edits = List.of();
        /** The item an UPDATE row (or one with nothing to change but its links) matched. */
        ItemDto item;
        /** Its link cells that are not blank, by column. */
        Map<String, String> linkCells = new LinkedHashMap<>();
        /** The link cells that change links, by column, once planned. */
        Map<String, String> linkWrites = new LinkedHashMap<>();
    }

    /**
     * The link cells of every row that writes (CREATE, UPDATE, and SKIP 변경 없음 of a matched item), planned in one call:
     * a refused cell makes its row ERROR; a cell that changes links adds its old and new codes to the row's changes and
     * counts them, and makes a 변경 없음 row UPDATE.
     */
    private void planLinks(List<RowPlan> plans) {
        List<LinkCells.Cell> cells = new ArrayList<>();
        List<RowPlan> owners = new ArrayList<>();
        for (RowPlan p : plans) {
            if (p.linkCells.isEmpty() || (p.create == null && p.item == null)) continue;
            for (var e : p.linkCells.entrySet()) {
                cells.add(new LinkCells.Cell(p.item == null ? null : p.item.id(), type, e.getKey(), e.getValue()));
                owners.add(p);
            }
        }
        if (cells.isEmpty()) return;
        List<LinkCells.Diff> diffs = ctx.links(cells);
        Map<RowPlan, List<ImportPreview.Error>> refused = new LinkedHashMap<>();
        Map<RowPlan, int[]> counts = new LinkedHashMap<>();
        Map<RowPlan, Map<String, List<String>>> changes = new HashMap<>();
        for (int i = 0; i < diffs.size(); i++) {
            LinkCells.Diff d = diffs.get(i);
            RowPlan p = owners.get(i);
            if (d.refusal() != null) {
                refused.computeIfAbsent(p, k -> new ArrayList<>()).add(error(d.column(), d.refusal().code(), d.refusal().message()));
                continue;
            }
            if (d.added().isEmpty() && d.removed().isEmpty()) continue;
            int[] n = counts.computeIfAbsent(p, k -> new int[2]);
            n[0] += d.added().size();
            n[1] += d.removed().size();
            changes.computeIfAbsent(p, k -> new LinkedHashMap<>()).put(d.column(), pair(p.create != null ? null : codes(d.before()), codes(d.now())));
            p.linkWrites.put(d.column(), p.linkCells.get(d.column()));
        }
        refused.forEach((p, errors) -> {
            p.linkWrites.clear();
            p.item = null;
            ImportPreview.Row r = p.row;
            error(p, r.sheet(), r.rowNum(), r.code(), errors);
        });
        counts.forEach((p, n) -> {
            if (refused.containsKey(p)) return;
            ImportPreview.Row r = p.row;
            Map<String, List<String>> all = new LinkedHashMap<>(r.changes());
            all.putAll(changes.get(p));
            String action = r.action().equals(SKIP) ? UPDATE : r.action();
            p.row = new ImportPreview.Row(r.sheet(), r.rowNum(), action, r.code(), all, r.errors(), action.equals(r.action()) ? r.note() : null,
                    n[0], n[1]);
        });
    }

    private static String codes(List<ItemLabel> labels) {
        return labels.isEmpty() ? null : String.join(", ", labels.stream().map(ItemLabel::code).toList());
    }

    private RowPlan planRow(Grid g, GridRow row, Map<String, String> seen) {
        RowPlan p = new RowPlan();
        String codeText = text(row, "code");
        String nameText = text(row, "name");
        if (codeText == null && nameText == null) return skip(p, g, row, null, "코드와 이름이 비어 있음");
        String skip = r.skipIfContains() == null || r.skipIfContains().isBlank() ? null : r.skipIfContains().strip();
        if (skip != null && ((codeText != null && codeText.contains(skip)) || (nameText != null && nameText.contains(skip)))) {
            return skip(p, g, row, codeText, "'" + skip + "' 포함");
        }
        List<ImportPreview.Error> errors = new ArrayList<>();

        ItemDto parent = null;
        if (child) {
            String parentText = text(row, PARENT);
            String k = key(parentText);
            if (parentText == null) errors.add(error(PARENT, "UNKNOWN_PARENT", "상위 항목의 코드가 비어 있습니다."));
            else if (ambiguousParents.contains(k)) errors.add(error(PARENT, "AMBIGUOUS_CODE", "같은 코드로 읽히는 상위 항목이 여럿입니다: " + parentText));
            else if ((parent = parentIndex.get(k)) == null) errors.add(error(PARENT, "UNKNOWN_PARENT", "상위 항목을 찾을 수 없습니다: " + parentText));
            if (parent == null) return error(p, g, row, codeText, errors);
        }

        // Looked up before it is checked: a cell that is no code at all (a label with a line break, a long sentence) in a
        // list that is only updated is just 목록에 없는 항목, not an error; a code is checked only when it would be written.
        String k = codeText == null ? null : scope(parent == null ? null : parent.id()) + key(codeText);
        if (k != null && ambiguous.contains(k)) {
            errors.add(error("code", "AMBIGUOUS_CODE", "같은 코드로 읽히는 항목이 여럿입니다: " + codeText));
            return error(p, g, row, codeText, errors);
        }
        ItemDto found = k == null ? null : index.get(k);
        if (found == null && !r.createMissing()) return skip(p, g, row, codeText, NOT_LISTED);
        if (found != null && !r.matchOnCode()) {
            errors.add(error("code", "DUPLICATE_CODE", "이미 있는 코드입니다: " + found.code()));
            return error(p, g, row, codeText, errors);
        }
        String code = null;
        if (found == null && codeText != null) {
            try {
                code = (String) FieldCoercer.coerceCore("code", codeText, null);
            } catch (FieldValueException e) {
                errors.add(error("code", e.code(), e.getMessage()));
                return error(p, g, row, codeText, errors);
            }
        }
        // only rows that would write count: a header row repeated on each sheet is just 목록에 없는 항목
        String before = k == null ? null : seen.putIfAbsent(k, where(g, row));
        if (before != null) {
            errors.add(error("code", "DUPLICATE_CODE", "같은 코드가 앞의 " + before + "에도 있습니다: " + codeText));
            return error(p, g, row, codeText, errors);
        }
        return found != null ? update(p, g, row, found, errors) : create(p, g, row, code, parent, errors);
    }

    private RowPlan create(RowPlan p, Grid g, GridRow row, String code, ItemDto parent, List<ImportPreview.Error> errors) {
        Map<String, Object> values = new LinkedHashMap<>();
        Map<String, List<String>> changes = new LinkedHashMap<>();
        if (code != null) {
            values.put("code", code);
            changes.put("code", pair(null, code));
        }
        Long biz;
        if (parent != null) {
            biz = parent.bizId();
        } else {
            Object b = core(row, "biz", errors);
            if (b != ABSENT && b != null) {
                values.put("biz", b);
                changes.put("biz", pair(null, display("biz", null, b)));
            }
            biz = b != ABSENT ? (Long) b : defaults.biz() != null ? defaults.biz() : type == ItemType.GOAL ? null : ctx.defaultBiz();
            if (b == ABSENT && defaults.biz() != null) values.put("biz", defaults.biz());
        }
        ResolvedTemplate t = template(biz);
        for (String address : columns.keySet()) {
            if (address.equals("code") || address.equals("biz") || address.equals(PARENT) || linkCell(p, row, address)) continue;
            FieldDef def = def(t, address, errors);
            if (address.startsWith(FIELDS) && def == null) continue;
            Object v = value(row, address, def, errors);
            if (v == ABSENT || v == null) continue;
            values.put(address, v);
            changes.put(address, pair(null, display(address, def, v)));
        }
        if (parent == null && defaults.system() != null) values.putIfAbsent("system", defaults.system());
        if (defaults.origin() != null) values.putIfAbsent("origin", defaults.origin());
        if (!(values.get("name") instanceof String n) || n.isBlank()) errors.add(error("name", NAME_REQUIRED, "이름이 비어 있습니다. 새 행에는 이름이 있어야 합니다."));
        if (!errors.isEmpty()) return error(p, g, row, code, errors);
        if (!ctx.canCreate(biz)) {
            errors.add(error(null, "FORBIDDEN", biz == null ? "업무가 비어 있어 추가할 수 없습니다. 업무 열을 매핑하거나 기본 업무를 고르세요." : "이 업무에 추가할 권한이 없습니다. 이 업무를 맡은 사람이나 관리자가 추가합니다."));
            return error(p, g, row, code, errors);
        }
        // P1 and I1's 확정: created at 작성중 all the same, as the batch does
        List<ImportPreview.Error> notes = new ArrayList<>();
        if (type.hasWorkflow() && values.containsKey("status") && !type.defaultStatuses().getFirst().equals(values.get("status"))) {
            values.remove("status");
            changes.remove("status");
            notes.add(error("status", ItemService.STATUS_READ_ONLY, ItemService.STATUS_BY_FLOW));
        } else if (values.get("status") instanceof String to && !ctx.canMoveStatus(biz, null, to)) {
            values.remove("status");
            changes.remove("status");
            notes.add(error("status", "FORBIDDEN", Permissions.SIGN_OFF));
        } else if (values.get("status") instanceof String to) { // 작성완료 written in full only, as the batch has it
            Optional<Transitions.Refusal> no = Transitions.refusal(type, null, to, t.fields(), filled(Map.of(), values), true, null);
            if (no.isPresent()) {
                values.remove("status");
                changes.remove("status");
                notes.add(error("status", no.get().code(), no.get().message()));
            }
        }
        p.create = new NewItem(type, parent == null ? null : parent.id(), null, values);
        p.row = new ImportPreview.Row(g.index(), row.rowNum(), CREATE, code, changes, notes, null);
        return p;
    }

    private RowPlan update(RowPlan p, Grid g, GridRow row, ItemDto item, List<ImportPreview.Error> errors) {
        Map<String, Object> next = new LinkedHashMap<>();
        Long biz = item.bizId();
        if (!child) {
            Object b = core(row, "biz", errors);
            if (b != ABSENT && b != null) {
                next.put("biz", b);
                biz = (Long) b;
            }
        }
        ResolvedTemplate t = template(biz);
        Map<String, FieldDef> defs = new HashMap<>();
        for (String address : columns.keySet()) {
            if (address.equals("code") || address.equals("biz") || address.equals(PARENT) || linkCell(p, row, address)) continue;
            FieldDef def = def(t, address, errors);
            if (address.startsWith(FIELDS) && def == null) continue;
            Object v = value(row, address, def, errors);
            if (v == ABSENT) continue;
            next.put(address, v);
            defs.put(address, def);
        }
        if (!errors.isEmpty()) return error(p, g, row, item.code(), errors);
        Map<String, List<String>> changes = new LinkedHashMap<>();
        List<FieldEdit> edits = new ArrayList<>();
        for (var e : next.entrySet()) {
            Object old = current(item, e.getKey());
            if (same(old, e.getValue())) continue;
            FieldDef def = defs.get(e.getKey());
            changes.put(e.getKey(), pair(display(e.getKey(), def, old), display(e.getKey(), def, e.getValue())));
            edits.add(new FieldEdit(item.id(), e.getKey(), e.getValue()));
        }
        if (edits.isEmpty()) {
            skip(p, g, row, item.code(), UNCHANGED);
            p.item = item; // its link cells may still change links
            return p;
        }
        boolean moves = changes.containsKey("biz");
        if (!ctx.canEdit(item, item.bizId()) || (moves && !ctx.canEdit(item, biz))) {
            errors.add(error(moves && ctx.canEdit(item, item.bizId()) ? "biz" : null, "FORBIDDEN", "이 항목을 고칠 권한이 없습니다. 이 업무를 맡은 사람이나 관리자가 고칩니다."));
            return error(p, g, row, item.code(), errors);
        }
        for (String field : changes.keySet()) {
            if (!field.equals("status") && !ctx.canChangeSignedOff(item)) errors.add(error(field, "FORBIDDEN", Permissions.SIGNED_OFF));
            else if (!ctx.canEditCell(item, field)) errors.add(error(field, "FORBIDDEN", Permissions.AS_WRITTEN));
            else if (field.equals("status") && type.hasWorkflow()) errors.add(error(field, ItemService.STATUS_READ_ONLY, ItemService.STATUS_BY_FLOW));
            else if (field.equals("status") && !ctx.canMoveStatus(biz, item.status(), (String) next.get("status"))) {
                errors.add(error(field, "FORBIDDEN", Permissions.SIGN_OFF));
            }
        }
        if (!errors.isEmpty()) return error(p, g, row, item.code(), errors);
        // 작성완료 as the batch has it: in only written in full, out only with a reason, which an import has none of. The
        // status cell alone is left out, and a row with nothing else to change is ERROR. A document the batch checks.
        List<ImportPreview.Error> notes = new ArrayList<>();
        if (changes.containsKey("status")) {
            Optional<Transitions.Refusal> no = Transitions.refusal(type, item.status(), (String) next.get("status"), t.fields(),
                    filled(item.fields(), next), false, null);
            if (no.isPresent()) {
                ImportPreview.Error refused = error("status", no.get().code(), no.get().message());
                changes.remove("status");
                edits.removeIf(e -> e.field().equals("status"));
                if (edits.isEmpty() && p.linkCells.isEmpty()) return error(p, g, row, item.code(), List.of(refused));
                notes.add(refused);
            }
        }
        p.edits = edits;
        p.item = item;
        p.row = new ImportPreview.Row(g.index(), row.rowNum(), UPDATE, item.code(), changes, notes, null);
        return p;
    }

    /** The keys of an item's fields once a row's values are in: those stored and those written, less those cleared. */
    private static Set<String> filled(Map<String, Object> stored, Map<String, Object> values) {
        Set<String> out = new HashSet<>(stored == null ? Set.of() : stored.keySet());
        values.forEach((address, v) -> {
            if (!address.startsWith(FIELDS)) return;
            if (v == null) out.remove(address.substring(FIELDS.length()));
            else out.add(address.substring(FIELDS.length()));
        });
        return out;
    }

    /** Whether the address is a link column; its cell, when not blank, is kept for {@link #planLinks}. */
    private boolean linkCell(RowPlan p, GridRow row, String address) {
        if (!address.startsWith(LinkColumn.PREFIX)) return false;
        String t = text(row, address);
        if (t != null) p.linkCells.put(address, t);
        return true;
    }

    // ---- values

    /** A single-column core value: ABSENT when the cell is blank. */
    private Object core(GridRow row, String address, List<ImportPreview.Error> errors) {
        if (!columns.containsKey(address)) return ABSENT;
        return value(row, address, null, errors);
    }

    private FieldDef def(ResolvedTemplate t, String address, List<ImportPreview.Error> errors) {
        if (!address.startsWith(FIELDS)) return null;
        String k = address.substring(FIELDS.length());
        for (FieldDef f : t.fields()) if (f.key().equals(k)) return f;
        errors.add(error(address, "UNKNOWN_FIELD", "이 업무의 템플릿에 없는 칸입니다: " + address));
        return null;
    }

    /**
     * The canonical value of the address in the row: ABSENT when every cell it reads is blank (no change); null only for
     * a multi-select whose marks are all off. A value that does not fit adds an error and gives ABSENT.
     */
    private Object value(GridRow row, String address, FieldDef def, List<ImportPreview.Error> errors) {
        List<Column> cols = columns.get(address);
        try {
            if (def == null) {
                String t = CellText.text(row.cell(cols.get(0).col()));
                if (t == null) return ABSENT;
                return FieldCoercer.coerceCore(address, t, ctx.lookups());
            }
            if (def.type() == FieldType.MULTI_SELECT) {
                boolean any = false;
                Set<String> chosen = new LinkedHashSet<>();
                for (Column c : cols) {
                    Object v = row.cell(c.col());
                    if (c.choice() != null) {
                        Boolean on = mark(v);
                        if (on == null) continue;
                        any = true;
                        if (on) chosen.add(c.choice());
                    } else if (v != null) {
                        any = true;
                        Object list = FieldCoercer.coerce(def, CellText.text(v), ctx.lookups());
                        if (list instanceof Collection<?> l) l.forEach(x -> chosen.add(String.valueOf(x)));
                    }
                }
                return any ? FieldCoercer.coerce(def, new ArrayList<>(chosen), ctx.lookups()) : ABSENT;
            }
            Object v = row.cell(cols.get(0).col());
            if (v == null) return ABSENT;
            return FieldCoercer.coerce(def, input(def, v), ctx.lookups());
        } catch (FieldValueException e) {
            errors.add(error(address, e.code(), e.getMessage()));
            return ABSENT;
        }
    }

    /** What the coercer gets for a cell: text, except numbers for NUMBER and values for DATE and BOOLEAN. */
    private static Object input(FieldDef def, Object v) {
        return switch (def.type()) {
            case NUMBER -> v instanceof BigDecimal d ? d.round(EXCEL_DIGITS) : CellText.text(v);
            case DATE -> v instanceof LocalDate || v instanceof LocalDateTime || v instanceof BigDecimal ? v : CellText.text(v);
            case BOOLEAN -> v instanceof Boolean || v instanceof BigDecimal ? v : CellText.text(v);
            default -> CellText.text(v);
        };
    }

    /** A check mark by the BOOLEAN rules; text that is not a mark (일부, 엑셀 내려받기) is on too; blank is null. */
    static Boolean mark(Object v) {
        if (v == null) return null;
        try {
            return (Boolean) FieldCoercer.coerce(MARK, v, null);
        } catch (FieldValueException e) {
            return true;
        }
    }

    private String text(GridRow row, String address) {
        List<Column> cols = columns.get(address);
        return cols == null ? null : CellText.text(row.cell(cols.get(0).col()));
    }

    private static Object current(ItemDto it, String address) {
        return switch (address) {
            case "code" -> it.code();
            case "name" -> blankToNull(it.name());
            case "biz" -> it.bizId();
            case "system" -> it.systemId();
            case "origin" -> it.origin();
            case "owner" -> it.ownerIds().isEmpty() ? null : it.ownerIds();
            case "status" -> blankToNull(it.status());
            default -> it.fields().get(address.substring(FIELDS.length()));
        };
    }

    /**
     * Equal canonical values: numbers by value, lists by their items, a rich text body by its text (all a sheet holds of
     * it, so a body whose text is unchanged keeps its headings, tables and pictures).
     */
    static boolean same(Object a, Object b) {
        if (a == null || b == null) return a == b;
        if (a instanceof Map<?, ?> || b instanceof Map<?, ?>) return Objects.equals(RichText.textOf(a), RichText.textOf(b));
        if (a instanceof Number x && b instanceof Number y) return new BigDecimal(x.toString()).compareTo(new BigDecimal(y.toString())) == 0;
        if (a instanceof Collection<?> x && b instanceof Collection<?> y) {
            return x.stream().map(String::valueOf).toList().equals(y.stream().map(String::valueOf).toList());
        }
        return a.equals(b);
    }

    /** A value as the preview shows it: names for ids, 현행/신규, 예/아니오, lists joined. */
    private String display(String address, FieldDef def, Object v) {
        if (v == null) return null;
        switch (address) {
            case "biz" -> {
                return ctx.name(Ref.BIZ, ((Number) v).longValue());
            }
            case "system" -> {
                return ctx.name(Ref.SYSTEM, ((Number) v).longValue());
            }
            case "owner" -> {
                return String.join(", ", ((Collection<?>) v).stream().map(x -> ctx.name(Ref.USER, ((Number) x).longValue())).toList());
            }
            case "origin" -> {
                return "NEW".equals(v) ? "신규" : "CURRENT".equals(v) ? "현행" : v.toString();
            }
            default -> { }
        }
        if (def == null) return v.toString();
        return switch (def.type()) {
            case USER -> v instanceof Number n ? ctx.name(Ref.USER, n.longValue()) : v.toString();
            case ITEM_REF -> v instanceof Number n ? ctx.name(Ref.ITEM, n.longValue()) : v.toString();
            case BOOLEAN -> Boolean.TRUE.equals(v) ? "예" : "아니오";
            case RICH_TEXT -> RichText.textOf(v);
            case MULTI_SELECT -> v instanceof Collection<?> c ? String.join(", ", c.stream().map(String::valueOf).toList()) : v.toString();
            case NUMBER -> v instanceof BigDecimal d ? d.stripTrailingZeros().toPlainString() : v.toString();
            default -> v.toString();
        };
    }

    // ---- helpers

    private ResolvedTemplate template(Long bizId) {
        return templates.computeIfAbsent(bizId == null ? -1L : bizId, k -> ctx.template(bizId));
    }

    private String key(String code) {
        return ImportPresets.matchKey(r.preset(), code);
    }

    private static String scope(Long parentId) {
        return (parentId == null ? "" : parentId.toString()) + "|";
    }

    private static void put(Map<String, ItemDto> index, Set<String> ambiguous, String k, ItemDto it) {
        ItemDto before = index.putIfAbsent(k, it);
        if (before != null && before.id() != it.id()) ambiguous.add(k);
    }

    private static String where(Grid g, GridRow row) {
        return (g.index() > 0 ? "'" + g.name() + "' 시트 " : "") + row.rowNum() + "행";
    }

    private static RowPlan skip(RowPlan p, Grid g, GridRow row, String code, String note) {
        p.row = new ImportPreview.Row(g.index(), row.rowNum(), SKIP, code, Map.of(), List.of(), note);
        return p;
    }

    private static RowPlan error(RowPlan p, Grid g, GridRow row, String code, List<ImportPreview.Error> errors) {
        return error(p, g.index(), row.rowNum(), code, errors);
    }

    private static RowPlan error(RowPlan p, int sheet, int rowNum, String code, List<ImportPreview.Error> errors) {
        p.create = null;
        p.edits = List.of();
        p.linkCells.clear();
        p.row = new ImportPreview.Row(sheet, rowNum, ERROR, code, Map.of(), List.copyOf(errors), null);
        return p;
    }

    private static ImportPreview.Error error(String target, String code, String message) {
        return new ImportPreview.Error(target, code, message);
    }

    private static List<String> pair(String old, String next) {
        return java.util.Arrays.asList(old, next);
    }

    private static String blankToNull(String s) {
        return s == null || s.isEmpty() ? null : s;
    }

    private static List<String> choices(FieldDef def) {
        Object c = def.options().get("choices");
        return c instanceof Collection<?> col ? col.stream().map(String::valueOf).toList() : List.of();
    }

    static ImportPreview.Summary summary(List<ImportPreview.Row> rows, int notListed) {
        int c = 0;
        int u = 0;
        int s = notListed;
        int e = 0;
        int added = 0;
        int removed = 0;
        for (ImportPreview.Row row : rows) {
            switch (row.action()) {
                case CREATE -> c++;
                case UPDATE -> u++;
                case SKIP -> s++;
                default -> e++;
            }
            added += row.linksAdded();
            removed += row.linksRemoved();
        }
        return new ImportPreview.Summary(c, u, s, e, added, removed);
    }

    private static ApiException invalidMapping(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_MAPPING", message);
    }

    private static ApiException unknownField(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "UNKNOWN_FIELD", message);
    }
}
