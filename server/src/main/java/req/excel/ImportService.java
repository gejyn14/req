package req.excel;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.excel.ImportPlanner.Plan;
import req.excel.ImportPlanner.Ref;
import req.excel.ImportSession.Stored;
import req.item.BatchResult;
import req.item.ItemDto;
import req.item.ItemService;
import req.item.Rejection;
import req.link.LinkCells;
import req.link.LinkColumn;
import req.meta.ItemType;
import req.project.Permissions;
import req.project.ProjectService;
import req.template.CoreContext;
import req.template.FieldCoercer;
import req.template.FieldValueException;
import req.template.ResolvedTemplate;
import req.template.TemplateContexts;
import req.template.TemplateService;
import tools.jackson.databind.json.JsonMapper;

/**
 * The Excel import: upload a workbook, preview what a request would do row by row, then commit it.
 *
 * <p>Rows are written through {@link ItemService#applyImport} with the importer's own rights: one batch in one
 * transaction (planning included), so a failure anywhere leaves nothing behind, and the list's viewers hear of it as of
 * any batch (above 500 items, a {@code reload}). Link columns are written after the batch, in the same transaction,
 * through {@link LinkCells} (the list's rule, its history and notices). It is not bound by the client batch limit, but by
 * {@value #MAX_ROWS} data rows per import. A row the importer may not create or change is ERROR FORBIDDEN in the preview
 * and left out, with every other ERROR row, while the rest commit. An upload belongs to its uploader (404 to anyone
 * else) and is gone once committed. There is no undo: each change is in its item's history under the batch.
 *
 * <p>Mappings are saved per project, type and name, with the header row they were made for; an upload whose header row
 * reads the same (trimmed, spaces collapsed, trailing blanks ignored) is offered that mapping, else one built from header
 * labels equal to the list's column labels ({@link ExportColumns}).
 */
@Service
public class ImportService {

    static final int MAX_ROWS = 50_000;
    /** How far down the header is looked for when no saved mapping fits. */
    static final int HEADER_SEARCH = 5;
    private static final int MAX_NAME = 100;
    private static final Set<String> DEFAULT_KEYS = Set.of("biz", "system", "origin");
    private static final String SEPARATOR = "\t";

    /** A saved mapping as the wizard lists it. */
    public record SavedMapping(String name, ImportRequest request, Instant updatedAt) {}

    private final ImportSession sessions;
    private final ImportMappingRepository repo;
    private final ItemService items;
    private final TemplateService templates;
    private final TemplateContexts lookups;
    private final Permissions permissions;
    private final ProjectService projects;
    private final UserDirectory directory;
    private final JsonMapper json;
    private final Clock clock;
    private final TransactionTemplate tx;
    private final LinkCells linkCells;

    public ImportService(ImportSession sessions, ImportMappingRepository repo, ItemService items, TemplateService templates,
            TemplateContexts lookups, Permissions permissions, ProjectService projects, UserDirectory directory, JsonMapper json, Clock clock,
            PlatformTransactionManager txManager, LinkCells linkCells) {
        this.linkCells = linkCells;
        this.sessions = sessions;
        this.repo = repo;
        this.items = items;
        this.templates = templates;
        this.lookups = lookups;
        this.permissions = permissions;
        this.projects = projects;
        this.directory = directory;
        this.json = json;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    // ---- upload

    /** Stores the workbook and describes it; {@code type} (the wizard's list) picks the suggestion, null for none. */
    public ImportUpload upload(UserPrincipal u, long projectId, ItemType type, MultipartFile file) {
        if (!u.role().writes()) throw Permissions.forbidden();
        if (projects.projects().stream().noneMatch(p -> p.id() == projectId)) {
            throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "프로젝트를 찾을 수 없습니다.");
        }
        if (file == null || file.isEmpty()) throw SheetReader.invalid("빈 파일입니다.");
        String fileName = file.getOriginalFilename() == null ? "" : file.getOriginalFilename();
        Stored s;
        try {
            try (InputStream in = file.getInputStream()) {
                SheetReader.checkHeader(in.readNBytes(8));
            }
            try (InputStream in = file.getInputStream()) {
                s = sessions.put(u, projectId, fileName, in);
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        List<ImportUpload.Sheet> sheets;
        try {
            sheets = SheetReader.describe(s.file());
        } catch (RuntimeException e) {
            sessions.remove(s.id());
            throw e;
        }
        ImportRequest suggested = null;
        String suggestedName = null;
        if (type != null) {
            for (ImportMappingRepository.Row m : repo.list(projectId, type)) {
                ImportRequest cfg = parse(m.config());
                if (cfg == null || cfg.headerRow() <= 0 || m.headerSignature().isEmpty()) continue;
                int sheet = Math.max(cfg.sheet(), 0);
                if (sheet >= sheets.size()) continue;
                if (signature(header(s, sheets, sheet, cfg.headerRow())).equals(m.headerSignature())) {
                    suggested = cfg;
                    suggestedName = m.name();
                    break;
                }
            }
            if (suggested == null && !sheets.isEmpty()) suggested = byLabels(u, projectId, type, sheets.getFirst().sample());
        }
        return new ImportUpload(s.id(), fileName, sheets, suggested, suggestedName);
    }

    /**
     * Header cells to columns whose label (as the list and the export name them) reads the same, from the row of the
     * first {@value #HEADER_SEARCH} that matches the most (a title above the header is common), the data from the row
     * after it; null when none matches.
     */
    /** Headers that workbooks exported before a rename carry, by today's header, so they still map. */
    private static final Map<String, String> FORMER_LABELS = Map.of(
            "반영 항목", "산출물",
            "원장 목표", "RFP 요구사항",
            "추진 과제", "RFP 요구사항",
            "목표ID", "RFP 요구사항ID",
            "목표명", "RFP 요구사항명",
            "과제ID", "RFP 요구사항ID",
            "과제명", "RFP 요구사항명");

    private ImportRequest byLabels(UserPrincipal u, long projectId, ItemType type, List<List<String>> sample) {
        ResolvedTemplate t = templates.resolve(projectId, type, items.defaultBiz(u, projectId));
        Map<String, String> targets = new LinkedHashMap<>(); // header key -> target
        ExportColumns.available(type, t.fields(), !t.statuses().isEmpty()).forEach((key, col) -> {
            String target = key.equals("originLabel") ? "origin" : key;
            boolean importable = target.equals("parent") || target.startsWith("fields.") || target.startsWith(LinkColumn.PREFIX)
                    || Set.of("code", "name", "system", "origin", "owner", "status").contains(target)
                    || (target.equals("biz") && type.kind() != ItemType.Kind.CHILD);
            if (importable) targets.putIfAbsent(CellText.headerKey(col.label()), target);
        });
        FORMER_LABELS.forEach((former, now) -> {
            String target = targets.get(CellText.headerKey(now));
            if (target != null) targets.putIfAbsent(CellText.headerKey(former), target);
        });
        List<ColumnMap> best = List.of();
        int headerRow = 0;
        for (int at = 1; at <= Math.min(HEADER_SEARCH, sample.size()); at++) {
            List<String> header = sample.get(at - 1);
            List<ColumnMap> mapping = new ArrayList<>();
            Set<String> used = new java.util.HashSet<>();
            for (int c = 0; c < header.size(); c++) {
                String target = targets.get(CellText.headerKey(header.get(c)));
                if (target != null && used.add(target)) mapping.add(new ColumnMap(c, target));
            }
            if (mapping.size() > best.size()) {
                best = mapping;
                headerRow = at;
            }
        }
        if (best.isEmpty()) return null;
        boolean code = best.stream().anyMatch(m -> m.target().equals("code"));
        return new ImportRequest(0, headerRow, headerRow + 1, type, best, code, true, Map.of(), null, null);
    }

    // ---- presets, preview, commit

    /** The preset's request for this upload ({@code sheet}: the sheet whose first rows hold the header, for 전체화면목록). */
    public ImportRequest preset(UserPrincipal u, UUID id, String preset, int sheet) {
        Stored s = sessions.get(u, id);
        if (preset == null || !ImportPresets.NAMES.contains(preset)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "UNKNOWN_PRESET", "알 수 없는 가져오기 형식입니다: " + preset);
        }
        int at = Math.max(sheet, 0);
        List<Object[]> rows = ImportPresets.WINGS_SCREEN_LIST.equals(preset) ? SheetReader.firstRows(s.file(), at, HEADER_SEARCH) : List.of();
        return ImportPresets.request(preset, at, rows);
    }

    /** What a commit of the request would do; writes nothing. */
    public ImportPreview preview(UserPrincipal u, UUID id, ImportRequest r) {
        Stored s = sessions.get(u, id);
        ImportPlanner planner = planner(u, s, r);
        return planner.plan(read(s, r, planner)).preview();
    }

    /**
     * Applies the CREATE and UPDATE rows as one batch, in one transaction, and records the batch as an import's
     * (import_batch); the upload is gone after. The file is read, every cell cleaned and the request planned before the
     * transaction opens; inside it the same rows are planned again against the list as it is then, and the batch runs. So
     * the list's locks are held for the batch alone.
     */
    public ImportResult commit(UserPrincipal u, UUID id, ImportRequest r) {
        Stored s = sessions.get(u, id);
        return sessions.commitOnce(id, () -> {
            ImportPlanner first = planner(u, s, r);
            SheetReader.Rows rows = read(s, r, first);
            Plan draft = first.plan(rows);
            ImportResult res = nothingToWrite(draft) ? result(draft, draft.rows(), null) : tx.execute(status -> {
                Plan plan = planner(u, s, r).plan(rows);
                if (nothingToWrite(plan)) return result(plan, plan.rows(), null);
                if (plan.batch().creates().isEmpty() && plan.batch().edits().isEmpty()) {
                    return result(plan, writeLinks(u, s.projectId(), plan, null, plan.rows()), null);
                }
                BatchResult done = items.applyImport(u, s.projectId(), plan.batch());
                repo.recordBatch(done.batchId(), s.projectId(), u.id(), clock.instant());
                return result(plan, writeLinks(u, s.projectId(), plan, done, merge(plan, done)), done.batchId());
            });
            return res.errors().isEmpty() ? res : new ImportResult(res.summary(), res.batchId(), res.errors(), errorFile(u, s, r, rows, res.errors()));
        });
    }

    /** The rows left out as a workbook of their own, kept as the user's download until it goes unused (오류 행만 엑셀로 받기). */
    private UUID errorFile(UserPrincipal u, Stored s, ImportRequest r, SheetReader.Rows rows, List<ImportPreview.Row> errors) {
        var out = new java.io.ByteArrayOutputStream();
        try {
            ImportErrors.write(out, s.file(), r, rows, errors);
            return sessions.putDownload(u, s.projectId(), ImportErrors.fileName(s.fileName()), new java.io.ByteArrayInputStream(out.toByteArray())).id();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** The user's own download: the error rows' workbook a commit left. */
    public Stored file(UserPrincipal u, UUID id) {
        return sessions.download(u, id);
    }

    private static boolean nothingToWrite(Plan plan) {
        return plan.batch().creates().isEmpty() && plan.batch().edits().isEmpty() && plan.links().isEmpty();
    }

    /**
     * The plan's link cells, of the rows the batch did not refuse (a create by the id it got), in one {@link LinkCells}
     * call: each row's link counts are what was written, and a cell refused now (the links changed since planning) makes
     * its row ERROR, as a refused batch cell does.
     */
    private List<ImportPreview.Row> writeLinks(UserPrincipal u, long projectId, Plan plan, BatchResult done, List<ImportPreview.Row> rows) {
        List<LinkCells.Cell> cells = new ArrayList<>();
        List<ImportPlanner.LinkWrite> sent = new ArrayList<>();
        for (ImportPlanner.LinkWrite w : plan.links()) {
            if (rows.get(w.row()).action().equals(ImportPlanner.ERROR)) continue;
            Long id = w.itemId() != null ? w.itemId() : done.createdIds().get(w.create());
            if (id == null) continue;
            cells.add(new LinkCells.Cell(id, null, w.column(), w.text()));
            sent.add(w);
        }
        if (cells.isEmpty()) return rows;
        List<LinkCells.Diff> diffs = linkCells.apply(u, projectId, cells).cells();
        Map<Integer, int[]> counts = new LinkedHashMap<>();
        Map<Integer, List<ImportPreview.Error>> refused = new LinkedHashMap<>();
        for (int i = 0; i < diffs.size(); i++) {
            LinkCells.Diff d = diffs.get(i);
            int at = sent.get(i).row();
            if (d.refusal() != null) {
                refused.computeIfAbsent(at, k -> new ArrayList<>()).add(new ImportPreview.Error(d.column(), d.refusal().code(), d.refusal().message()));
            }
            int[] n = counts.computeIfAbsent(at, k -> new int[2]);
            n[0] += d.added().size();
            n[1] += d.removed().size();
        }
        List<ImportPreview.Row> out = new ArrayList<>(rows);
        counts.forEach((at, n) -> {
            ImportPreview.Row row = out.get(at);
            List<ImportPreview.Error> no = refused.get(at);
            if (no == null) {
                out.set(at, new ImportPreview.Row(row.sheet(), row.rowNum(), row.action(), row.code(), row.changes(), row.errors(), row.note(), n[0], n[1]));
                return;
            }
            List<ImportPreview.Error> all = new ArrayList<>(row.errors());
            all.addAll(no);
            out.set(at, new ImportPreview.Row(row.sheet(), row.rowNum(), ImportPlanner.ERROR, row.code(), Map.of(), all, row.note(), n[0], n[1]));
        });
        return out;
    }

    private static ImportResult result(Plan plan, List<ImportPreview.Row> rows, UUID batchId) {
        List<ImportPreview.Row> errors = rows.stream().filter(x -> x.action().equals(ImportPlanner.ERROR)).toList();
        return new ImportResult(ImportPlanner.summary(rows, plan.notListed()), batchId, errors, null);
    }

    /**
     * The batch's own refusals (only when the list changed between planning and the batch's locks: a code taken
     * meanwhile, a right withdrawn) added to their rows; a refused create makes its row ERROR.
     */
    private static List<ImportPreview.Row> merge(Plan plan, BatchResult done) {
        List<ImportPreview.Row> rows = new ArrayList<>(plan.rows());
        Map<Integer, Integer> createOfRow = new HashMap<>();
        plan.rowOfCreate().forEach((create, row) -> createOfRow.put(row, create));
        Map<Integer, List<ImportPreview.Error>> extra = new LinkedHashMap<>();
        for (Rejection rj : done.rejected()) {
            Integer at = rj.createIndex() != null ? plan.rowOfCreate().get(rj.createIndex())
                    : rj.itemId() != null ? plan.rowOfItem().get(rj.itemId()) : null;
            if (at != null) extra.computeIfAbsent(at, k -> new ArrayList<>()).add(new ImportPreview.Error(rj.field(), rj.code(), rj.message()));
        }
        extra.forEach((at, errors) -> {
            ImportPreview.Row row = rows.get(at);
            Integer create = createOfRow.get(at);
            boolean failed = create == null || done.createdIds().get(create) == null;
            List<ImportPreview.Error> all = new ArrayList<>(row.errors());
            all.addAll(errors);
            rows.set(at, new ImportPreview.Row(row.sheet(), row.rowNum(), failed ? ImportPlanner.ERROR : row.action(), row.code(),
                    failed ? Map.of() : row.changes(), all, row.note(), failed ? 0 : row.linksAdded(), failed ? 0 : row.linksRemoved()));
        });
        return rows;
    }

    /** The upload's data rows for the request: at most {@value #MAX_ROWS} of them, the planner's {@code keep} applied. */
    private static SheetReader.Rows read(Stored s, ImportRequest r, ImportPlanner planner) {
        SheetReader.Rows rows = SheetReader.read(s.file(), r.sheet(), r.dataStartRow(), MAX_ROWS, planner.keep());
        if (r.sheet() >= 0 && rows.grids().isEmpty()) throw badRequest("INVALID_REQUEST", "그 시트가 없습니다: " + (r.sheet() + 1) + "번째");
        return rows;
    }

    /** Checks the request (400 on anything wrong with it as a whole) and readies a planner for it. */
    private ImportPlanner planner(UserPrincipal u, Stored s, ImportRequest r) {
        if (r == null || r.type() == null) throw badRequest("INVALID_REQUEST", "목록 종류가 없습니다.");
        if (r.sheet() < -1) throw badRequest("INVALID_REQUEST", "시트 번호가 올바르지 않습니다.");
        if (r.headerRow() < 0 || r.dataStartRow() < 1 || r.dataStartRow() <= r.headerRow()) {
            throw badRequest("INVALID_REQUEST", "데이터 시작 행은 1 이상이고 머리글 행보다 아래여야 합니다.");
        }
        if (r.preset() != null) {
            if (!ImportPresets.NAMES.contains(r.preset())) throw badRequest("UNKNOWN_PRESET", "알 수 없는 가져오기 형식입니다: " + r.preset());
            if (r.type() != ItemType.SCREEN) throw badRequest("INVALID_REQUEST", "WINGS 형식은 화면 목록에만 쓸 수 있습니다.");
        }
        Db ctx = new Db(u, s.projectId(), r.type());
        return new ImportPlanner(r, defaults(u, ctx, r), ctx);
    }

    /** {@code biz}: a 업무 the importer may add to for the type; {@code system}: one of the project's; {@code origin}: 현행 or 신규. */
    private ImportPlanner.Defaults defaults(UserPrincipal u, Db ctx, ImportRequest r) {
        for (String k : r.defaults().keySet()) if (!DEFAULT_KEYS.contains(k)) throw badRequest("INVALID_REQUEST", "알 수 없는 기본값입니다: " + k);
        try {
            Long biz = null;
            Object b = r.defaults().get("biz");
            if (b instanceof Number n) {
                biz = projects.biz(ctx.projectId).stream().filter(x -> x.id() == n.longValue() && x.active()).findFirst().map(x -> x.id())
                        .orElseThrow(() -> new FieldValueException("UNKNOWN_BIZ", "알 수 없는 업무입니다: " + n));
            } else if (text(b) != null) {
                biz = (Long) FieldCoercer.coerceCore("biz", text(b), ctx.lookups());
            }
            if (biz != null && !permissions.canCreate(u, r.type(), biz)) throw badRequest("FORBIDDEN", "기본 업무에 추가할 권한이 없습니다.");
            Long system = null;
            Object sys = r.defaults().get("system");
            if (sys instanceof Number n) {
                system = projects.systems(ctx.projectId).stream().filter(x -> x.id() == n.longValue()).findFirst().map(x -> x.id())
                        .orElseThrow(() -> new FieldValueException("UNKNOWN_SYSTEM", "알 수 없는 현행 시스템입니다: " + n));
            } else if (text(sys) != null) {
                system = (Long) FieldCoercer.coerceCore("system", text(sys), ctx.lookups());
            }
            String origin = (String) FieldCoercer.coerceCore("origin", text(r.defaults().get("origin")), ctx.lookups());
            return new ImportPlanner.Defaults(biz, system, origin);
        } catch (FieldValueException e) {
            throw badRequest(e.code(), e.getMessage());
        }
    }

    private static String text(Object v) {
        return v == null ? null : (String) FieldCoercer.coerceCore("name", v, null);
    }

    // ---- saved mappings

    /** Saves (or replaces, by name) the request as a mapping of its type, with this upload's header row as its signature. */
    public SavedMapping saveMapping(UserPrincipal u, UUID id, String name, ImportRequest r) {
        Stored s = sessions.get(u, id);
        String n = name == null ? "" : name.strip();
        if (n.isEmpty() || n.length() > MAX_NAME) throw badRequest("INVALID_REQUEST", "매핑 이름은 1~" + MAX_NAME + "자로 입력하세요.");
        planner(u, s, r);
        String signature = r.headerRow() <= 0 ? "" : signature(texts(SheetReader.row(s.file(), Math.max(r.sheet(), 0), r.headerRow())));
        Instant now = clock.instant();
        repo.upsert(s.projectId(), r.type(), n, signature, json.writeValueAsString(r), u.id(), now);
        return new SavedMapping(n, r, now);
    }

    public List<SavedMapping> mappings(long projectId, ItemType type) {
        List<SavedMapping> out = new ArrayList<>();
        for (ImportMappingRepository.Row m : repo.list(projectId, type)) {
            ImportRequest cfg = parse(m.config());
            if (cfg != null) out.add(new SavedMapping(m.name(), cfg, m.updatedAt()));
        }
        return out;
    }

    private ImportRequest parse(String config) {
        try {
            return json.readValue(config, ImportRequest.class);
        } catch (RuntimeException e) {
            return null; // a mapping saved under an older shape: not offered
        }
    }

    /** The header row's cells as text: from the upload's sample when it is in the first 20 rows. */
    private static List<String> header(Stored s, List<ImportUpload.Sheet> sheets, int sheet, int headerRow) {
        List<List<String>> sample = sheets.get(sheet).sample();
        if (headerRow <= SheetReader.SAMPLE_ROWS) return headerRow <= sample.size() ? sample.get(headerRow - 1) : List.of();
        return texts(SheetReader.row(s.file(), sheet, headerRow));
    }

    private static List<String> texts(Object[] cells) {
        List<String> out = new ArrayList<>();
        for (Object c : cells) {
            String t = CellText.text(c);
            out.add(t == null ? "" : t);
        }
        return out;
    }

    /** The header cells, each trimmed with its spaces collapsed, trailing blank ones left out, joined by a tab. */
    static String signature(List<String> header) {
        List<String> parts = header.stream().map(CellText::signaturePart).toList();
        int end = parts.size();
        while (end > 0 && parts.get(end - 1).isEmpty()) end--;
        return String.join(SEPARATOR, parts.subList(0, end));
    }

    private static ApiException badRequest(String code, String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, code, message);
    }

    // ---- the planner's view of the database

    /** One request's lookups, remembered for its length (a preview or a commit). */
    private final class Db implements ImportPlanner.Context {
        final UserPrincipal u;
        final long projectId;
        final ItemType type;
        private final Map<Long, ResolvedTemplate> resolved = new HashMap<>();
        private final Map<String, Object> memo = new HashMap<>();
        private CoreContext core;
        private Long defaultBiz;
        private boolean defaultBizKnown;
        private Map<Long, String> bizNames;
        private Map<Long, String> systemNames;
        private final Map<Long, String> itemCodes = new HashMap<>();

        Db(UserPrincipal u, long projectId, ItemType type) {
            this.u = u;
            this.projectId = projectId;
            this.type = type;
        }

        @Override
        public ResolvedTemplate template(Long bizId) {
            return resolved.computeIfAbsent(bizId == null ? -1L : bizId, k -> templates.resolve(projectId, type, bizId));
        }

        @Override
        public CoreContext lookups() {
            if (core == null) {
                CoreContext base = lookups.forProject(projectId, template(null).statuses());
                core = new CoreContext() {
                    @Override
                    public Long userByLoginOrName(String text) {
                        return remember("user:" + text, () -> base.userByLoginOrName(text));
                    }

                    @Override
                    public Long itemByCode(ItemType t, String code) {
                        return remember("item:" + t + ":" + code, () -> base.itemByCode(t, code));
                    }

                    @Override
                    public Long bizByCodeOrName(String text) {
                        return remember("biz:" + text, () -> base.bizByCodeOrName(text));
                    }

                    @Override
                    public Long systemByName(String name) {
                        return remember("system:" + name, () -> base.systemByName(name));
                    }

                    @Override
                    public List<String> statuses() {
                        return base.statuses();
                    }
                };
            }
            return core;
        }

        /** Remembers answers and refusals alike. */
        private Long remember(String key, Supplier<Long> lookup) {
            if (memo.containsKey(key)) {
                Object v = memo.get(key);
                if (v instanceof FieldValueException e) throw e;
                return (Long) v;
            }
            try {
                Long v = lookup.get();
                memo.put(key, v);
                return v;
            } catch (FieldValueException e) {
                memo.put(key, e);
                throw e;
            }
        }

        @Override
        public List<ItemDto> existing() {
            return items.list(projectId, type, null);
        }

        @Override
        public List<LinkCells.Diff> links(List<LinkCells.Cell> cells) {
            return linkCells.plan(u, projectId, cells);
        }

        @Override
        public List<ItemDto> parents() {
            return type.parent() == null ? List.of() : items.list(projectId, type.parent(), null);
        }

        @Override
        public Long defaultBiz() {
            if (!defaultBizKnown) {
                defaultBiz = items.defaultBiz(u, projectId);
                defaultBizKnown = true;
            }
            return defaultBiz;
        }

        @Override
        public boolean canCreate(Long bizId) {
            return permissions.canCreate(u, type, bizId);
        }

        @Override
        public boolean canChangeSignedOff(ItemDto item) {
            return permissions.canChangeSignedOff(u, type, item.bizId(), item.status());
        }

        @Override
        public boolean canMoveStatus(Long bizId, String from, String to) {
            return permissions.canMoveStatus(u, type, bizId, from, to);
        }

        @Override
        public boolean canEdit(ItemDto item, Long bizId) {
            return permissions.canEdit(u, type, bizId, item.createdBy());
        }

        @Override
        public boolean canEditCell(ItemDto item, String field) {
            return permissions.canEditCell(u, type, item.bizId(), item.createdBy(), item.ownerIds(), field);
        }

        @Override
        public String name(Ref ref, long id) {
            String n = switch (ref) {
                case BIZ -> {
                    if (bizNames == null) {
                        bizNames = new HashMap<>();
                        projects.biz(projectId).forEach(b -> bizNames.put(b.id(), b.name()));
                    }
                    yield bizNames.get(id);
                }
                case SYSTEM -> {
                    if (systemNames == null) {
                        systemNames = new HashMap<>();
                        projects.systems(projectId).forEach(x -> systemNames.put(x.id(), x.name()));
                    }
                    yield systemNames.get(id);
                }
                case USER -> directory.find(id).map(UserPrincipal::displayName).orElse(null);
                case ITEM -> itemCodes.computeIfAbsent(id, k -> {
                    try {
                        return items.get(k).code();
                    } catch (ApiException e) {
                        return null;
                    }
                });
            };
            return n != null ? n : "#" + id;
        }
    }
}
