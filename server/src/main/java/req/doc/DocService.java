package req.doc;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.Cause;
import req.change.Change;
import req.change.ChangeLog;
import req.change.Origin;
import req.change.Summary;
import req.common.ApiException;
import req.doc.DocRepository.Facts;
import req.doc.DocRepository.Logged;
import req.doc.DocRepository.ReadableRow;
import req.doc.DocRepository.Snapshot;
import req.doc.DocRepository.Stored;
import req.mention.MentionIndex;
import req.project.Permissions;
import req.template.RichText;
import req.template.TemplateRepository;
import tools.jackson.databind.json.JsonMapper;

/**
 * What a document's sockets and pages need of the database, and the rules on it: who may change a document, whether a
 * whole state may replace the updates it says it holds, and when the readable copy and its history row are written.
 */
@Service
public class DocService {

    private static final Logger log = LoggerFactory.getLogger(DocService.class);
    private static final JsonMapper JSON = JsonMapper.shared();
    static final int SNIPPET = 120;
    /** The longest markdown a copy may carry: as long as the longest document JSON (RichText.DOCUMENT_MAX_BYTES). */
    static final int MARKDOWN_MAX_CHARS = 4 * 1024 * 1024;

    private final DocRepository repo;
    private final TemplateRepository templates;
    private final Permissions permissions;
    private final UserDirectory users;
    private final MentionIndex mentions;
    private final ChangeLog changes;
    private final TransactionTemplate tx;
    private final TransactionTemplate readTx;

    DocService(DocRepository repo, TemplateRepository templates, Permissions permissions, UserDirectory users, MentionIndex mentions,
            ChangeLog changes, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.templates = templates;
        this.permissions = permissions;
        this.users = users;
        this.mentions = mentions;
        this.changes = changes;
        this.tx = new TransactionTemplate(txManager);
        this.readTx = new TransactionTemplate(txManager);
        this.readTx.setReadOnly(true);
        this.readTx.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
    }

    /** The item's facts when it is live and its type has a document in its project. */
    Optional<Facts> documentOf(long itemId) {
        return repo.facts(itemId).filter(Facts::live)
                .filter(f -> templates.template(f.projectId(), f.type(), false).map(TemplateRepository.TemplateRow::document).orElse(false));
    }

    Facts requireDocument(long itemId) {
        return documentOf(itemId).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "문서를 찾을 수 없습니다."));
    }

    Optional<Facts> facts(long itemId) {
        return repo.facts(itemId);
    }

    /** Changing the document is changing what the item says. */
    boolean canWrite(UserPrincipal u, Facts f) {
        return f.live() && permissions.canRewrite(u, f.type(), f.bizId(), f.createdBy(), f.ownerIds());
    }

    void ensure(long itemId) {
        repo.ensure(itemId);
    }

    Stored stored(long itemId) {
        return readTx.execute(s -> repo.stored(itemId));
    }

    DocRepository.ReadableState readableState(long itemId) {
        return repo.readableState(itemId);
    }

    /** One row, committed when this returns. */
    void append(long itemId, long seq, byte[] update, long userId, Instant at) {
        repo.append(itemId, seq, update, userId, at);
    }

    /** {@code actor} put in @chips of {@code users} with the update stored as {@code seq}: kept until a copy holds it. */
    void claim(long itemId, long seq, long actor, Set<Long> users) {
        repo.claim(itemId, seq, actor, List.copyOf(users));
    }

    /**
     * Keeps {@code state} as the snapshot at {@code seq} when it holds every struct and every delete of the stored state
     * up to there (the latest snapshot and the updates after it) and its state vector is the one it claims. The updates
     * the previous snapshot covered are let go; this snapshot's are kept until the next one. False, and nothing written,
     * otherwise.
     */
    boolean compact(long itemId, long seq, byte[] state, byte[] claimedStateVector, long userId, Instant at) {
        Coverage upload;
        Map<Long, Long> claimed;
        try {
            upload = YUpdate.read(state);
            claimed = YProtocol.stateVector(claimedStateVector);
        } catch (YFormatException e) {
            log.warn("Compaction of document {} refused: {}", itemId, e.getMessage());
            return false;
        }
        if (!claimed.equals(upload.stateVector())) {
            log.warn("Compaction of document {} refused: its state vector is not the one its state has", itemId);
            return false;
        }
        Boolean kept = tx.execute(s -> {
            Snapshot latest = repo.latestSnapshot(itemId).orElse(null);
            long from = latest == null ? 0 : latest.seq();
            if (from >= seq) return false;
            List<Logged> replaced = repo.updates(itemId, from, seq);
            if (replaced.isEmpty() || replaced.getLast().seq() != seq) return false;
            Coverage stored = latest == null ? new Coverage() : YUpdate.read(latest.data());
            for (Logged l : replaced) stored.add(YUpdate.read(l.data()));
            if (!upload.covers(stored)) {
                log.warn("Compaction of document {} at {} refused: the state lacks some of the stored updates", itemId, seq);
                return false;
            }
            Set<Long> people = new LinkedHashSet<>();
            replaced.forEach(l -> people.add(l.userId()));
            repo.keep(itemId, seq, state, claimedStateVector, userId, at, List.copyOf(people), replaced.getFirst().at(), replaced.getLast().at(), from);
            return true;
        });
        return Boolean.TRUE.equals(kept);
    }

    /**
     * Stores the readable copy a writer sent ({@code {"doc": …, "markdown": "…", "drawing": […]}}), unless one holding a
     * later update is stored. Its markdown and drawing are stored with it every time; the export reads the one and a
     * 기준선's 비교 the other. A copy without a drawing leaves it unknown (null). A copy whose doc differs from the stored
     * one adds one history row (the document's length before and after, and who wrote the updates in between), makes
     * the document's {@code item_mention} rows what its #chips name, and tells the people its @chips name that the
     * stored copy did not. Each is told by whoever put their chip in ({@code claimed}, by user), else by the sender, and
     * no one is told of their own chip. It is also a content change of the item, as a field edit is: 영향확인 and the
     * bell follow it. The document's row lock keeps two copies of one document from replacing its
     * rows at once.
     */
    void saveReadable(long itemId, long projectId, long seq, String json, long userId, Instant at) {
        Map<String, Object> value;
        String markdown;
        String drawing;
        try {
            Map<?, ?> copy = JSON.readValue(json, Map.class);
            value = RichText.document(copy.get("doc"));
            markdown = markdown(copy.get("markdown"));
            drawing = drawing(copy.get("drawing"));
        } catch (RuntimeException e) {
            log.warn("Readable copy of document {} refused: {}", itemId, e.getMessage());
            return;
        }
        String doc = JSON.writeValueAsString(value.get("doc"));
        String text = (String) value.get("text");
        tx.executeWithoutResult(s -> {
            ReadableRow before = repo.lockReadable(itemId).orElse(null);
            Map<Long, Long> claimed = repo.claimed(itemId, seq);
            repo.dropClaims(itemId, seq);
            if (before == null || seq < before.seq()) return;
            // a drawing alone (P4b) is a change of the Y.Doc; the first copy it brings is of a document nobody wrote in
            boolean same = before.json() == null ? blank(value.get("doc")) : Objects.equals(JSON.readTree(before.json()), JSON.readTree(doc));
            repo.saveReadable(itemId, Math.max(seq, before.seq()), same && before.json() != null ? before.json() : doc, text,
                    text.toLowerCase(Locale.ROOT), markdown, drawing, userId, at);
            if (same) return;
            List<Long> people = repo.authors(itemId, before.seq(), seq);
            String old = before.json() == null ? null : JSON.writeValueAsString(Map.of("chars", before.text().length()));
            repo.insertHistory(itemId, userId, at, old, JSON.writeValueAsString(Map.of("chars", text.length(), "people", people)), null);
            RichText.Mentioned was = RichText.mentions(before.json() == null ? null : Map.of("doc", JSON.readValue(before.json(), Map.class)));
            RichText.Mentioned now = RichText.mentions(value);
            if (!was.items().isEmpty() || !now.items().isEmpty()) mentions.replace(itemId, MentionIndex.DOCUMENT, now.items());
            Map<Long, List<Long>> byActor = new LinkedHashMap<>();
            for (long named : now.users()) {
                if (was.users().contains(named)) continue;
                long actor = claimed.getOrDefault(named, userId);
                if (actor != named) byActor.computeIfAbsent(actor, k -> new ArrayList<>()).add(named);
            }
            byActor.forEach((actor, named) ->
                    changes.append(projectId, new Cause(actor, Origin.USER, at), List.of(new Change.Mentioned(itemId, MentionIndex.DOCUMENT, named))));
            Summary said = Summary.of(new Summary.Line(itemId + ":document", "문서", null, null, blocksChanged(before.json(), doc)));
            repo.facts(itemId).ifPresent(f -> changes.append(f.projectId(), new Cause(userId, Origin.USER, at),
                    List.of(new Change.Content(itemId, f.type(), null, said))));
        });
    }

    /**
     * The readable copy of an update the server stored itself (a 현행 분석 import): {@code value} is RichText.document's,
     * its markdown as the import read it, no drawing. One history row with {@code cause}, the document's #chips in
     * {@code item_mention}, and a content change told as an import's (no 영향확인, no bell). In one transaction.
     */
    void saveImported(long itemId, long projectId, long seq, Map<String, Object> value, String markdown, long userId, String cause, Instant at) {
        tx.executeWithoutResult(s -> saveImportedNow(itemId, projectId, seq, value, markdown, userId, cause, at));
    }

    private void saveImportedNow(long itemId, long projectId, long seq, Map<String, Object> value, String markdown, long userId, String cause,
            Instant at) {
        String doc = JSON.writeValueAsString(value.get("doc"));
        String text = (String) value.get("text");
        ReadableRow before = repo.lockReadable(itemId).orElse(null);
        if (before == null || seq < before.seq()) return;
        repo.saveReadable(itemId, seq, doc, text, text.toLowerCase(Locale.ROOT), markdown(markdown), "[]", userId, at);
        String old = before.json() == null ? null : JSON.writeValueAsString(Map.of("chars", before.text().length()));
        repo.insertHistory(itemId, userId, at, old, JSON.writeValueAsString(Map.of("chars", text.length(), "people", List.of(userId))), cause);
        RichText.Mentioned was = RichText.mentions(before.json() == null ? null : Map.of("doc", JSON.readValue(before.json(), Map.class)));
        RichText.Mentioned now = RichText.mentions(value);
        if (!was.items().isEmpty() || !now.items().isEmpty()) mentions.replace(itemId, MentionIndex.DOCUMENT, now.items());
        changes.append(projectId, new Cause(userId, Origin.IMPORT, at), List.of(new Change.Content(itemId, repo.facts(itemId).orElseThrow().type(), null)));
    }

    /** Whether the readable copy is of update {@code seq} and is {@code doc} (its JSON shape). */
    boolean readableIs(long itemId, long seq, Object doc) {
        return readTx.execute(s -> repo.readableRow(itemId)).filter(r -> r.seq() == seq && r.json() != null)
                .map(r -> JSON.readValue(r.json(), Map.class).equals(JSON.readValue(JSON.writeValueAsString(doc), Map.class))).orElse(false);
    }

    /** The readable copy's text, empty when there is none: whether a document holds anything. */
    String readableText(long itemId) {
        return repo.text(itemId).orElse("");
    }

    /** How many blocks B1's comparison finds changed between two readable docs (JSON; the first may be null). */
    static int blocksChanged(String beforeJson, String afterJson) {
        Map<?, ?> was = beforeJson == null ? null : JSON.readValue(beforeJson, Map.class);
        return BlockDiff.diff(BlockDiff.blocks(was), BlockDiff.blocks(JSON.readValue(afterJson, Map.class))).size();
    }

    /** A document with nothing in it: no block, or the one empty paragraph an editor shows. */
    private static boolean blank(Object doc) {
        Object content = doc instanceof Map<?, ?> m ? m.get("content") : null;
        if (!(content instanceof List<?> blocks) || blocks.isEmpty()) return true;
        return blocks.size() == 1 && blocks.getFirst() instanceof Map<?, ?> b && "paragraph".equals(b.get("type"))
                && !(b.get("content") instanceof List<?> inline && !inline.isEmpty());
    }

    /** The markdown of a copy: text up to {@link #MARKDOWN_MAX_CHARS}; none is empty (a page from before markdown). */
    private static String markdown(Object raw) {
        if (raw == null) return "";
        if (!(raw instanceof String md)) throw new IllegalArgumentException("markdown is not text");
        if (md.length() > MARKDOWN_MAX_CHARS) throw new IllegalArgumentException("markdown longer than " + MARKDOWN_MAX_CHARS);
        return md;
    }

    /** The drawing of a copy, its elements bottom first, as JSON; none is null (a copy from before B1). */
    private static String drawing(Object raw) {
        if (raw == null) return null;
        if (!(raw instanceof List<?> elements) || !elements.stream().allMatch(e -> e instanceof Map<?, ?>)) {
            throw new IllegalArgumentException("drawing is not a list of elements");
        }
        return JSON.writeValueAsString(elements);
    }

    // ---- pages

    public record UserRef(long id, String name) {}

    public record Version(long id, long seq, Instant madeAt, UserRef madeBy, List<UserRef> people, Instant firstAt, Instant lastAt, int bytes) {}

    List<Version> versions(long itemId) {
        requireDocument(itemId);
        return repo.versions(itemId).stream()
                .map(v -> new Version(v.id(), v.seq(), v.madeAt(), user(v.madeBy()), v.people().stream().map(this::user).toList(), v.firstAt(),
                        v.lastAt(), v.bytes()))
                .toList();
    }

    byte[] version(long itemId, long versionId) {
        requireDocument(itemId);
        return repo.snapshotData(itemId, versionId).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "버전을 찾을 수 없습니다."));
    }

    /** 이 버전으로 되돌리기 took the version's content: it outlives thinning for a while ({@link DocThinner}). */
    void restored(UserPrincipal u, long itemId, long versionId, Instant at) {
        Facts f = requireDocument(itemId);
        if (!canWrite(u, f)) throw Permissions.forbidden();
        if (!repo.markRestored(itemId, versionId, at)) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "버전을 찾을 수 없습니다.");
    }

    private UserRef user(long id) {
        return new UserRef(id, users.find(id).map(UserPrincipal::displayName).orElse("(알 수 없음)"));
    }

    /**
     * The readable copies ({doc, text}) of those items that have one, by item id; a 화면's with its drawing as the copy
     * brought it ({@code drawing}: its elements, bottom first).
     */
    public Map<Long, Map<String, Object>> readable(java.util.Collection<Long> itemIds) {
        Map<Long, Map<String, Object>> out = new java.util.LinkedHashMap<>();
        repo.readable(itemIds).forEach((id, copy) -> {
            Map<String, Object> c = new LinkedHashMap<>();
            c.put("doc", JSON.readValue(copy.json(), Map.class));
            c.put("text", copy.text());
            if (copy.drawing() != null) c.put("drawing", JSON.readValue(copy.drawing(), List.class));
            out.put(id, c);
        });
        return out;
    }

    /** The plain text of the item's readable copy, or null when it has none. */
    public String text(long itemId) {
        return repo.text(itemId).filter(t -> !t.isEmpty()).orElse(null);
    }

    // ---- search

    public record Hit(req.link.ItemRef item, String parentCode, String snippet) {}

    public static final int SEARCH_LIMIT = 20;

    public List<Hit> search(long projectId, String q) {
        String text = q == null ? "" : q.strip().toLowerCase(Locale.ROOT);
        if (text.isEmpty()) return List.of();
        String like = "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
        List<DocRepository.Hit> rows = readTx.execute(s -> {
            repo.planForTheseValues();
            return repo.search(projectId, like, SEARCH_LIMIT);
        });
        List<Hit> out = new ArrayList<>();
        for (DocRepository.Hit h : rows) out.add(new Hit(h.item(), h.parentCode(), snippet(h.text(), text)));
        return out;
    }

    /** At most {@link #SNIPPET} characters of the text around the first match, with an ellipsis where it is cut. */
    static String snippet(String text, String lowerNeedle) {
        String flat = text.replace('\n', ' ').replace('\t', ' ');
        int at = Math.max(0, flat.toLowerCase(Locale.ROOT).indexOf(lowerNeedle));
        if (flat.length() <= SNIPPET) return flat;
        int start = Math.max(0, Math.min(at - (SNIPPET - lowerNeedle.length()) / 2, flat.length() - SNIPPET));
        int end = Math.min(flat.length(), start + SNIPPET);
        return (start > 0 ? "…" : "") + flat.substring(start, end).strip() + (end < flat.length() ? "…" : "");
    }
}
