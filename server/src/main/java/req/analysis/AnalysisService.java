package req.analysis;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;
import org.dhatim.fastexcel.Workbook;
import org.dhatim.fastexcel.Worksheet;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.analysis.AnalysisChangedEvent.Mark;
import req.analysis.AnalysisRepository.Prov;
import req.analysis.AnalysisUpload.Problem;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.item.Batch;
import req.item.FieldEdit;
import req.item.HistoryEvent;
import req.item.ItemDto;
import req.item.ItemService;
import req.item.ItemLabel;
import req.link.LinkCells;
import req.link.LinkColumn;
import req.link.LinkService;
import req.link.LinkSet;
import req.link.LinkView;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.Permissions;
import tools.jackson.databind.json.JsonMapper;

/**
 * 현행 분석 imports (A1): a file a tool outside req wrote is checked whole and written in the background; what it wrote
 * is AI 작성 · 검토 전 until a BA of the 업무 (or ADMIN) confirms it; a rerun's news for what people wrote or confirmed
 * waits as proposals. req makes no AI call: it only reads the tool's file.
 */
@Service
public class AnalysisService {

    /** An {@code analysis_item} row not reviewed yet, for reads outside this package (the Excel export). */
    public static final String UNREVIEWED_SQL = AnalysisRepository.unreviewed("");

    /** Whether lists of the type carry 현행 분석 marks: the types it writes, and their rows. */
    public static boolean marks(ItemType type) {
        return AnalysisCheck.TYPES.contains(type) || type.parent() != null && AnalysisCheck.TYPES.contains(type.parent());
    }

    private static final JsonMapper JSON = JsonMapper.shared();
    /** The largest upload read, gzip or not, once unpacked. */
    static final long MAX_BYTES = 512L * 1024 * 1024;

    private final AnalysisRepository repo;
    private final AnalysisCheck check;
    private final AnalysisRunner runner;
    private final ItemService items;
    private final LinkCells linkCells;
    private final LinkService links;
    private final Permissions permissions;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final TransactionTemplate tx;

    AnalysisService(AnalysisRepository repo, AnalysisCheck check, AnalysisRunner runner, ItemService items, LinkCells linkCells, LinkService links,
            Permissions permissions, ApplicationEventPublisher events, Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.check = check;
        this.runner = runner;
        this.items = items;
        this.linkCells = linkCells;
        this.links = links;
        this.permissions = permissions;
        this.events = events;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    /** A run as the page shows it. {@code problems}: an INVALID check's; {@code summary}: what it did (so far). */
    public record RunView(long id, String fileName, String label, String state, String phase, int total, int done, Instant startedAt,
            Instant finishedAt, String userName, Map<String, Object> summary, List<Problem> problems, String error) {}

    /** Runs stopped by a restart are FAILED with what they did; someone resumes them. */
    @EventListener(ApplicationReadyEvent.class)
    public void onReady() {
        tx.executeWithoutResult(s -> repo.failRunning(clock.instant()));
    }

    // ---- uploads and runs

    /** Reads, checks and (when nothing is wrong) queues the file. The body is the upload's JSON, gzip or not. */
    public RunView upload(UserPrincipal u, long projectId, byte[] body) {
        requireImporter(u);
        AnalysisUpload up;
        try {
            up = JSON.readValue(unpack(body), AnalysisUpload.class);
        } catch (RuntimeException e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FILE", "파일을 읽지 못했습니다. 현행 분석이 만든 파일인지 확인해 주세요.");
        }
        String fileName = up.fileName() == null || up.fileName().isBlank() ? "현행 분석" : up.fileName();
        AnalysisCheck.Result r = check.check(u, projectId, up);
        Instant now = clock.instant();
        if (r.plan() == null) {
            String label = "현행 분석 " + (up.analyzedAt() == null ? "" : up.analyzedAt());
            long id = tx.execute(s -> repo.insertRun(projectId, u.id(), fileName, label, "INVALID", now, JSON.writeValueAsString(r.problems()), null, 0));
            return view(id);
        }
        byte[] payload = pack(JSON.writeValueAsBytes(r.plan()));
        long id = tx.execute(s -> repo.insertRun(projectId, u.id(), fileName, r.plan().label(), "QUEUED", now, null, payload, 0));
        runner.submit(id, u);
        return view(id);
    }

    public RunView run(UserPrincipal u, long id) {
        AnalysisRepository.Run r = repo.run(id).orElseThrow(AnalysisService::notFound);
        requireImporter(u);
        return view(r);
    }

    public List<RunView> runs(UserPrincipal u, long projectId) {
        requireImporter(u);
        return repo.runs(projectId, 20).stream().map(this::view).toList();
    }

    /** Goes on with a run stopped part way, as {@code u}, from what it had done. */
    public RunView resume(UserPrincipal u, long id) {
        AnalysisRepository.Run r = repo.run(id).orElseThrow(AnalysisService::notFound);
        requireImporter(u);
        if (!"FAILED".equals(r.state())) throw new ApiException(HttpStatus.CONFLICT, "NOT_STOPPED", "멈춘 가져오기만 이어서 할 수 있습니다.");
        AnalysisPlan plan = AnalysisRunner.decode(repo.payload(id).orElseThrow(AnalysisService::notFound));
        for (AnalysisPlan.Planned p : plan.items()) if (!permissions.canManageBiz(u, p.bizId())) throw Permissions.forbidden();
        runner.submit(id, u);
        return view(id);
    }

    /** 오류 목록 받기: a check's problems as a workbook (파일, 항목, 필드, 오류). */
    public byte[] errors(UserPrincipal u, long id) {
        AnalysisRepository.Run r = repo.run(id).orElseThrow(AnalysisService::notFound);
        requireImporter(u);
        List<Problem> problems = problems(r);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            Workbook wb = new Workbook(out, "req", null);
            Worksheet ws = wb.newWorksheet("오류");
            String[] header = {"파일", "항목", "칸", "오류"};
            for (int c = 0; c < header.length; c++) {
                ws.value(0, c, header[c]);
                ws.style(0, c).bold().set();
            }
            for (int i = 0; i < problems.size(); i++) {
                Problem p = problems.get(i);
                ws.value(i + 1, 0, p.file());
                ws.value(i + 1, 1, p.item());
                ws.value(i + 1, 2, p.field());
                ws.value(i + 1, 3, p.message());
            }
            ws.width(0, 24);
            ws.width(1, 20);
            ws.width(2, 24);
            ws.width(3, 80);
            wb.finish();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return out.toByteArray();
    }

    public String errorsFileName(long id) {
        AnalysisRepository.Run r = repo.run(id).orElseThrow(AnalysisService::notFound);
        String base = r.fileName().replaceAll("\\.(json|zip)$", "").replaceAll("[\\\\/:*?\"<>|]", "").strip();
        return (base.isEmpty() ? "현행 분석" : base) + " 오류 목록.xlsx";
    }

    // ---- review and proposals

    /** 검토 완료: the items (and their child rows) confirmed as {@code u}, each with an EVENT row; returns how many changed. */
    public int review(UserPrincipal u, long projectId, Collection<Long> itemIds) {
        List<ItemDto> its = items.get(new TreeSet<>(itemIds));
        for (ItemDto it : its) {
            if (projectOf(it) != projectId) throw notFound();
            if (!canReview(u, it)) throw Permissions.forbidden();
        }
        Instant now = clock.instant();
        List<Mark> marks = new ArrayList<>();
        Integer n = tx.execute(s -> {
            Set<Long> ids = new TreeSet<>();
            for (ItemDto it : its) ids.add(it.id());
            Map<Long, Long> parentOf = new HashMap<>();
            for (AnalysisRepository.ChildRow c : repo.children(ids)) {
                ids.add(c.id());
                parentOf.put(c.id(), c.parentId());
            }
            Map<Long, Prov> provs = repo.lockProvs(ids);
            List<HistoryEvent> rows = new ArrayList<>();
            Map<Long, String> labels = new HashMap<>();
            int count = 0;
            for (Prov p : provs.values()) {
                if (p.reviewed()) continue;
                Prov done = new Prov(p.itemId(), p.projectId(), p.type(), p.runId(), u.id(), now, p.seen(), p.wrote(), p.proposals(), p.docSeq(),
                        p.docHash(), p.made());
                repo.save(done);
                if (!parentOf.containsKey(p.itemId())) {
                    count++;
                    String label = labels.computeIfAbsent(p.runId(), r -> repo.run(r).map(AnalysisRepository.Run::label).orElse(""));
                    rows.add(new HistoryEvent(p.itemId(), HistoryEvent.Kind.REVIEW, null, Map.of("run", label), null));
                }
                marks.add(new Mark(p.itemId(), p.type(), parentOf.get(p.itemId()), false, p.proposals()));
            }
            if (!rows.isEmpty()) items.recordEvents(u.id(), now, rows);
            return count;
        });
        publish(projectId, marks);
        return n == null ? 0 : n;
    }

    /**
     * Applies the item's proposal at {@code address} as {@code u}'s own edit, and drops it. The document's proposal is a
     * named version the editor restores (버전 기록): its content arrives as the person's edit, so here it is only dropped.
     */
    public void apply(UserPrincipal u, long itemId, String address) {
        ItemDto it = items.get(itemId);
        if (!canReview(u, it)) throw Permissions.forbidden();
        Prov p = repo.prov(itemId).orElseThrow(AnalysisService::noProposal);
        if (!p.proposals().containsKey(address)) throw noProposal();
        long projectId = projectOf(it);
        if ("document".equals(address)) {
            Mark dropped = tx.execute(s -> dropProposal(it, address));
            publish(projectId, dropped == null ? List.of() : List.of(dropped));
            return;
        }
        Object value = p.proposals().get(address);
        String cause = cause(p);
        Mark mark = tx.execute(s -> {
            if (AnalysisRunner.DELETE.equals(address)) {
                delete(u, projectId, List.of(itemId), cause);
                return dropProposal(it, address);
            }
            if (address.startsWith(AnalysisRunner.DELETE + ":")) return unlink(u, projectId, it, address, AnalysisRunner.codes(value));
            LinkColumn col = LinkColumn.parse(address);
            if (col != null) {
                @SuppressWarnings("unchecked")
                List<String> codes = (List<String>) value;
                LinkCells.Applied done = linkCells.apply(u, projectId, List.of(new LinkCells.Cell(itemId, it.type(), address, String.join(", ", codes))));
                LinkCells.Diff d = done.cells().getFirst();
                if (d.refusal() != null) throw new ApiException(HttpStatus.CONFLICT, d.refusal().code(), d.refusal().message());
            } else {
                var r = items.applyWithCause(u, projectId, new Batch(List.of(), List.of(new FieldEdit(itemId, address, value)), List.of(), List.of(),
                        List.of()), cause);
                if (!r.rejected().isEmpty()) throw new ApiException(HttpStatus.CONFLICT, r.rejected().getFirst().code(), r.rejected().getFirst().message());
            }
            return dropProposal(it, address);
        });
        publish(projectId, mark == null ? List.of() : List.of(mark));
    }

    /** What a bulk accept of 삭제 제안 takes: the items (or rows) of {@code ids} with one, and the links that go with them. */
    public record Deletions(int items, int links) {}

    public Deletions deletionsOf(UserPrincipal u, long projectId, Collection<Long> itemIds) {
        List<ItemDto> its = proposedDeletions(u, projectId, itemIds);
        return new Deletions(its.size(), repo.linksOf(its.stream().map(ItemDto::id).toList()));
    }

    /**
     * 삭제 제안 받아들이기 of the selected rows: those with one go to 휴지통 as {@code u}'s own delete (one batch per run
     * that proposed them), told as a person's delete is. Returns how many went, and the links that went with them.
     */
    public Deletions acceptDeletions(UserPrincipal u, long projectId, Collection<Long> itemIds) {
        List<ItemDto> its = proposedDeletions(u, projectId, itemIds);
        if (its.isEmpty()) return new Deletions(0, 0);
        List<Long> ids = its.stream().map(ItemDto::id).toList();
        int links = repo.linksOf(ids);
        List<Mark> marks = tx.execute(s -> {
            Map<Long, Prov> provs = repo.lockProvs(ids);
            Map<String, List<Long>> byCause = new LinkedHashMap<>();
            for (ItemDto it : its) {
                Prov p = provs.get(it.id());
                if (p != null && p.proposals().containsKey(AnalysisRunner.DELETE)) byCause.computeIfAbsent(cause(p), c -> new ArrayList<>()).add(it.id());
            }
            byCause.forEach((cause, some) -> delete(u, projectId, some, cause));
            List<Mark> m = new ArrayList<>();
            for (ItemDto it : its) {
                Mark d = dropProposal(it, AnalysisRunner.DELETE);
                if (d != null) m.add(d);
            }
            return m;
        });
        publish(projectId, marks);
        return new Deletions(marks.size(), links);
    }

    /** The live items of {@code ids} with a 삭제 제안, each one the user may review; 403 for any other they may not. */
    private List<ItemDto> proposedDeletions(UserPrincipal u, long projectId, Collection<Long> itemIds) {
        List<ItemDto> out = items.get(repo.proposedDeletions(projectId, new TreeSet<>(itemIds)));
        for (ItemDto it : out) if (!canReview(u, it)) throw Permissions.forbidden();
        return out;
    }

    private void delete(UserPrincipal u, long projectId, List<Long> ids, String cause) {
        var r = items.applyWithCause(u, projectId, new Batch(List.of(), List.of(), ids, List.of(), List.of()), cause);
        if (!r.rejected().isEmpty()) throw new ApiException(HttpStatus.CONFLICT, r.rejected().getFirst().code(), r.rejected().getFirst().message());
    }

    /**
     * Removes the item's links of the column to {@code codes} as {@code u}'s own cell edit, and drops the proposal: those
     * links are no longer the import's, and the codes leave a proposal of the column beside them.
     */
    private Mark unlink(UserPrincipal u, long projectId, ItemDto it, String address, List<String> codes) {
        String column = address.substring(AnalysisRunner.DELETE.length() + 1);
        LinkCells.Diff now = linkCells.plan(u, projectId, List.of(new LinkCells.Cell(it.id(), it.type(), column, ""))).getFirst();
        List<String> keep = now.before().stream().map(l -> l.code()).filter(c -> !codes.contains(c)).toList();
        LinkCells.Diff d = linkCells.apply(u, projectId, List.of(new LinkCells.Cell(it.id(), it.type(), column, String.join(", ", keep)))).cells()
                .getFirst();
        if (d.refusal() != null) throw new ApiException(HttpStatus.CONFLICT, d.refusal().code(), d.refusal().message());
        Prov p = repo.lockProvs(List.of(it.id())).get(it.id());
        Map<String, Object> wrote = new LinkedHashMap<>(p.wrote());
        Map<String, Object> proposals = new LinkedHashMap<>(p.proposals());
        proposals.remove(address);
        if (wrote.get(column) instanceof List<?>) wrote.put(column, AnalysisRunner.codes(wrote.get(column)).stream().filter(c -> !codes.contains(c)).toList());
        if (proposals.get(column) instanceof List<?>) {
            proposals.put(column, AnalysisRunner.codes(proposals.get(column)).stream().filter(c -> !codes.contains(c)).toList());
        }
        Prov next = new Prov(p.itemId(), p.projectId(), p.type(), p.runId(), p.reviewedBy(), p.reviewedAt(), p.seen(), wrote, proposals, p.docSeq(),
                p.docHash(), p.made());
        repo.save(next);
        return new Mark(it.id(), p.type(), it.parentId(), AnalysisRunner.unreviewed(next), proposals);
    }

    /** The cause of a proposal's history rows: the run that made it. */
    private String cause(Prov p) {
        return "PROPOSAL:" + p.runId() + ":" + repo.run(p.runId()).map(AnalysisRepository.Run::label).orElse("");
    }

    /** Dismisses the item's proposal at {@code address}: the same value from a later run stays dismissed. */
    public void dismiss(UserPrincipal u, long itemId, String address) {
        ItemDto it = items.get(itemId);
        if (!canReview(u, it)) throw Permissions.forbidden();
        Instant now = clock.instant();
        Mark mark = tx.execute(s -> {
            Prov p = repo.lockProvs(List.of(itemId)).get(itemId);
            if (p == null || !p.proposals().containsKey(address)) throw noProposal();
            Map<String, Object> before = new LinkedHashMap<>();
            before.put("field", address);
            before.put("value", p.proposals().get(address));
            items.recordEvents(u.id(), now, List.of(new HistoryEvent(itemId, HistoryEvent.Kind.PROPOSAL, before, null, null)));
            return dropProposal(it, address);
        });
        publish(projectOf(it), mark == null ? List.of() : List.of(mark));
    }

    /** Drops the proposal; what the run last saw stays, so a 삭제 제안 accepted or rejected is not made again. */
    private Mark dropProposal(ItemDto it, String address) {
        Prov p = repo.lockProvs(List.of(it.id())).get(it.id());
        if (p == null) return null;
        Map<String, Object> proposals = new LinkedHashMap<>(p.proposals());
        proposals.remove(address);
        Prov next = new Prov(p.itemId(), p.projectId(), p.type(), p.runId(), p.reviewedBy(), p.reviewedAt(), p.seen(), p.wrote(), proposals, p.docSeq(),
                p.docHash(), p.made());
        repo.save(next);
        return new Mark(it.id(), p.type(), it.parentId(), AnalysisRunner.unreviewed(next), proposals);
    }

    // ---- what people see

    /** A list's marks ({@code ListPayload.analysis}): ids not reviewed, and proposals by item id then address. */
    public record ListMarks(List<Long> unreviewed, Map<Long, Map<String, Object>> proposals) {
        public static final ListMarks NONE = new ListMarks(List.of(), Map.of());
    }

    public ListMarks marks(long projectId, ItemType type, Long parentId) {
        List<Long> unreviewed = new ArrayList<>();
        Map<Long, Map<String, Object>> proposals = new LinkedHashMap<>();
        for (AnalysisRepository.ListRow r : repo.listRows(projectId, type, parentId)) {
            if (r.unreviewed()) unreviewed.add(r.itemId());
            if (!r.proposals().isEmpty()) proposals.put(r.itemId(), r.proposals());
        }
        return new ListMarks(unreviewed, proposals);
    }

    /**
     * One item's mark for 정보 and 문서: {@code fields} are those the import wrote that still hold its value (AI 작성);
     * null when no import wrote or proposed anything of it. {@code linked}: with a 삭제 제안, what the item is linked to
     * now, as its 연결 탭 names it.
     */
    public record ItemMark(boolean unreviewed, String run, Instant reviewedAt, String reviewedBy, List<String> fields, Map<String, Object> proposals,
            boolean document, boolean canReview, List<Linked> linked) {}

    /** One link of an item: its label from the item's side (사용, 사용처), the other end's code and name. */
    public record Linked(String what, String code, String name) {}

    public ItemMark mark(UserPrincipal u, long itemId) {
        Prov p = repo.prov(itemId).orElse(null);
        if (p == null) return null;
        ItemDto it = items.get(itemId);
        Map<String, Object> current = repo.current(List.of(itemId)).getOrDefault(itemId, Map.of());
        List<String> fields = new ArrayList<>();
        p.wrote().forEach((a, v) -> {
            if (LinkColumn.parse(a) == null && AnalysisRules.same(current.get(a), v)) fields.add(a);
            else if (LinkColumn.parse(a) != null) fields.add(a);
        });
        String run = repo.run(p.runId()).map(AnalysisRepository.Run::label).orElse("");
        String by = p.reviewedBy() == null ? null : repo.userName(p.reviewedBy());
        List<Linked> linked = new ArrayList<>();
        if (p.proposals().containsKey(AnalysisRunner.DELETE)) {
            LinkSet set = links.touching(List.of(itemId), EnumSet.allOf(LinkType.class));
            Map<Long, ItemLabel> ends = new HashMap<>();
            for (ItemLabel l : set.ends()) ends.put(l.id(), l);
            for (LinkView l : set.links()) {
                boolean out = l.fromId() == itemId;
                ItemLabel other = ends.get(out ? l.toId() : l.fromId());
                if (other != null) linked.add(new Linked(out ? l.type().forwardLabel() : l.type().reverseLabel(), other.code(), other.name()));
            }
        }
        return new ItemMark(AnalysisRunner.unreviewed(p), run, p.reviewedAt(), by, fields, p.proposals(), p.docSeq() != null, canReview(u, it), linked);
    }

    /** The top-level items of one place a 현행 분석 wrote, and those confirmed: 현황's 검토율. */
    public record Reviewed(Long bizId, Long systemId, ItemType type, int items, int reviewed) {}

    /** 검토율 for 현황 and its nightly record, per 업무, 현행 시스템 and type. On the caller's transaction. */
    public List<Reviewed> reviewCounts(long projectId) {
        return repo.reviewCounts(projectId).stream().map(r -> new Reviewed(r.bizId(), r.systemId(), r.type(), r.items(), r.reviewed())).toList();
    }

    public List<AnalysisRepository.Named> namedVersions(long itemId) {
        return repo.named(itemId);
    }

    public byte[] namedVersion(long itemId, long id) {
        return repo.namedData(itemId, id).orElseThrow(AnalysisService::notFound);
    }

    // ----

    private boolean canReview(UserPrincipal u, ItemDto it) {
        return u.role() == Role.ADMIN || it.bizId() != null && permissions.canManageBiz(u, it.bizId());
    }

    private long projectOf(ItemDto it) {
        return items.projectOf(it.id());
    }

    private static void requireImporter(UserPrincipal u) {
        if (u.role() != Role.ADMIN && u.role() != Role.BA) throw Permissions.forbidden();
    }

    private void publish(long projectId, List<Mark> marks) {
        if (!marks.isEmpty()) events.publishEvent(new AnalysisChangedEvent(projectId, marks));
    }

    private RunView view(long id) {
        return view(repo.run(id).orElseThrow(AnalysisService::notFound));
    }

    @SuppressWarnings("unchecked")
    private RunView view(AnalysisRepository.Run r) {
        Map<String, Object> summary = r.summary() == null ? null : JSON.readValue(r.summary(), LinkedHashMap.class);
        List<Problem> problems = problems(r);
        return new RunView(r.id(), r.fileName(), r.label(), r.state(), r.phase(), r.total(), r.done(), r.startedAt(), r.finishedAt(), r.userName(),
                summary, problems.size() > 200 ? problems.subList(0, 200) : problems, r.error());
    }

    private static List<Problem> problems(AnalysisRepository.Run r) {
        if (r.problems() == null) return List.of();
        return List.of(JSON.readValue(r.problems(), Problem[].class));
    }

    private static byte[] unpack(byte[] body) {
        if (body.length < 2 || (body[0] & 0xff) != 0x1f || (body[1] & 0xff) != 0x8b) return body;
        try (GZIPInputStream in = new GZIPInputStream(new ByteArrayInputStream(body))) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            long total = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > MAX_BYTES) throw new ApiException(HttpStatus.CONTENT_TOO_LARGE, "TOO_LARGE", "파일이 너무 큽니다.");
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        } catch (IOException e) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FILE", "파일을 읽지 못했습니다. 다시 올려 주세요.");
        }
    }

    static byte[] pack(byte[] json) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (GZIPOutputStream gz = new GZIPOutputStream(out)) {
            gz.write(json);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return out.toByteArray();
    }

    private static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "가져오기를 찾을 수 없습니다.");
    }

    private static ApiException noProposal() {
        return new ApiException(HttpStatus.NOT_FOUND, "NO_PROPOSAL", "제안이 없습니다.");
    }
}
