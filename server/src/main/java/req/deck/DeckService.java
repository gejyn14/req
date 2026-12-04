package req.deck;

import java.awt.Dimension;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.LongConsumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;
import req.attachment.BlobStore;
import req.attachment.BlobStore.Received;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.project.BizView;
import req.project.Permissions;
import req.project.ProjectService;
import tools.jackson.databind.json.JsonMapper;

/**
 * 기획서: PPT and Excel files kept as they came, a version per upload. The text of each slide, or the cells of each sheet,
 * are read while the upload waits; slide pictures are drawn after it ({@link DeckDrawer}), and the page shows each slide
 * as it is ready.
 */
@Service
public class DeckService {

    static final int MAX_SLIDES = 500;
    static final long MAX_XLSX_BYTES = 30L * 1024 * 1024;
    public static final String PPTX = "PPTX";
    public static final String XLSX = "XLSX";
    private static final Logger log = LoggerFactory.getLogger(DeckService.class);

    public record VersionView(int version, String fileName, long size, int slides, String uploadedBy, Instant uploadedAt) {}

    /** {@code state}: READY (drawn), DRAWING, or FAILED (could not be drawn). */
    public record SlideView(int no, String title, boolean hidden, String state) {}

    public record SheetView(int no, String name, boolean hidden, int rows, int cols, boolean truncated) {}

    /** The RFP 요구사항 a 기획서 belongs to. */
    public record GoalRef(long id, String code, String name) {}

    /**
     * A deck with one version's slides or sheets ({@code shown}); width and height are that version's slide size in points.
     * {@code kind}: PPTX or XLSX. {@code goal}: its RFP 요구사항, null for none.
     */
    public record DeckView(long id, long bizId, String title, String kind, GoalRef goal, boolean canUpload, boolean canDelete, List<VersionView> versions,
            int shown, int width, int height, List<SlideView> slides, List<SheetView> sheets) {}

    /** A deck in the list, by its newest version; {@code slides} counts an Excel file's sheets. */
    public record DeckSummary(long id, long bizId, String title, String kind, GoalRef goal, int version, int slides, int drawn, String fileName,
            String uploadedBy, Instant uploadedAt) {}

    /** One version's slides with their text, for the AI. */
    public record SlideText(int no, String title, String body, String notes, String boxes, boolean hidden, String state) {}

    public record Served(Path path, String fileName) {}

    private final DeckRepository repo;
    private final BlobStore blobs;
    private final ProjectService projects;
    private final Permissions permissions;
    private final DeckFonts fonts;
    private final DeckDrawer drawer;
    private final JsonMapper json;
    private final Clock clock;
    private final TransactionTemplate tx;
    /** A workbook is read whole into memory; two at a time at most. */
    private final Semaphore workbooks = new Semaphore(2);

    DeckService(DeckRepository repo, BlobStore blobs, ProjectService projects, Permissions permissions, DeckFonts fonts, DeckDrawer drawer,
            JsonMapper json, Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.blobs = blobs;
        this.projects = projects;
        this.permissions = permissions;
        this.fonts = fonts;
        this.drawer = drawer;
        this.json = json;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    /** The project's 기획서, or only one RFP 요구사항's with {@code goalId}. */
    public List<DeckSummary> list(long projectId, Long goalId) {
        projects.biz(projectId); // 404 for an unknown project
        return repo.decks(projectId).stream().filter(r -> goalId == null || r.goal() != null && r.goal().id() == goalId)
                .map(r -> new DeckSummary(r.id(), r.bizId(), r.title(), r.kind(), ref(r.goal()), r.newest().version(), r.newest().slides(), r.drawn(), r.newest().fileName(),
                        r.newest().uploadedBy(), r.newest().uploadedAt()))
                .toList();
    }

    /** A new deck in the 업무 from its first file, under the RFP 요구사항 {@code goalId} when given. */
    public DeckView create(UserPrincipal u, long projectId, long bizId, Long goalId, MultipartFile file) {
        BizView biz = projects.biz(projectId).stream().filter(b -> b.id() == bizId && b.active()).findFirst()
                .orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "BAD_BIZ", "없는 업무입니다."));
        if (!permissions.canUploadDeck(u, biz.id())) throw Permissions.forbidden();
        if (goalId != null) goal(projectId, goalId);
        return store(u, null, biz.id(), goalId, null, file);
    }

    /** Puts the deck under an RFP 요구사항, or under none with null. Whoever may upload to the deck may. */
    public DeckView setGoal(UserPrincipal u, long deckId, Long goalId) {
        DeckRepository.DeckRow d = deck(deckId);
        if (!permissions.canUploadDeck(u, d.bizId())) throw Permissions.forbidden();
        if (goalId != null) goal(d.projectId(), goalId);
        repo.setGoal(deckId, goalId);
        return view(u, deckId, null);
    }

    private DeckRepository.GoalRow goal(long projectId, long goalId) {
        return repo.goal(projectId, goalId).orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "BAD_GOAL", "없는 RFP 요구사항입니다."));
    }

    private static GoalRef ref(DeckRepository.GoalRow g) {
        return g == null ? null : new GoalRef(g.id(), g.code(), g.name());
    }

    /** The deck's next version. */
    public DeckView addVersion(UserPrincipal u, long deckId, MultipartFile file) {
        DeckRepository.DeckRow d = deck(deckId);
        if (!permissions.canUploadDeck(u, d.bizId())) throw Permissions.forbidden();
        return store(u, deckId, d.bizId(), null, d.kind(), file);
    }

    public DeckView view(UserPrincipal u, long deckId, Integer version) {
        DeckRepository.DeckRow d = deck(deckId);
        List<DeckRepository.VersionRow> all = repo.versions(deckId);
        DeckRepository.VersionRow v = pick(all, version);
        GoalRef goal = d.goalId() == null ? null : ref(repo.goal(d.projectId(), d.goalId()).orElse(null));
        return new DeckView(d.id(), d.bizId(), d.title(), d.kind(), goal, permissions.canUploadDeck(u, d.bizId()), canDelete(u, d),
                all.stream().map(DeckService::view).toList().reversed(), v.version(), v.width(), v.height(),
                repo.slides(v.id()).stream().map(s -> new SlideView(s.no(), s.title(), s.hidden(), state(s))).toList(),
                repo.sheets(v.id()).stream().map(s -> new SheetView(s.no(), s.name(), s.hidden(), s.rows(), s.cols(), s.truncated())).toList());
    }

    /** One sheet of an Excel version as stored JSON: {widths, cells, merges, styles, hiddenRows, hiddenCols}. */
    public String grid(long deckId, Integer version, int no) {
        DeckRepository.VersionRow v = pick(repo.versions(deck(deckId).id()), version);
        return repo.grid(v.id(), no).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "기획서에 " + no + "번 시트가 없습니다."));
    }

    /** One version's slides with their text and text boxes. */
    public List<SlideText> texts(long deckId, Integer version) {
        DeckRepository.VersionRow v = pick(repo.versions(deck(deckId).id()), version);
        return repo.slides(v.id()).stream().map(s -> new SlideText(s.no(), s.title(), s.body(), s.notes(), s.boxes(), s.hidden(), state(s))).toList();
    }

    /** The newest version number, or {@code version} when the deck has it. */
    public int versionOf(long deckId, Integer version) {
        return pick(repo.versions(deck(deckId).id()), version).version();
    }

    /** A slide's picture or thumbnail; empty until it is drawn. */
    public Optional<Path> image(long deckId, int version, int no, boolean thumb) {
        DeckRepository.VersionRow v = pick(repo.versions(deck(deckId).id()), version);
        return repo.slides(v.id()).stream().filter(s -> s.no() == no).findFirst()
                .map(s -> thumb ? s.thumb() : s.image()).map(blobs::path).filter(Files::isRegularFile);
    }

    /** The file of a version as it was uploaded. */
    public Served file(long deckId, int version) {
        DeckRepository.VersionRow v = pick(repo.versions(deck(deckId).id()), version);
        return new Served(blobs.path(v.sha256()), v.fileName());
    }

    public void delete(UserPrincipal u, long deckId) {
        DeckRepository.DeckRow d = deck(deckId);
        if (!canDelete(u, d)) throw Permissions.forbidden();
        tx.executeWithoutResult(s -> repo.delete(deckId, clock.instant()));
    }

    /** Who may take a 기획서 away: who made it, a BA of its 업무, or ADMIN. */
    private boolean canDelete(UserPrincipal u, DeckRepository.DeckRow d) {
        return d.createdBy() == u.id() && permissions.canUploadDeck(u, d.bizId()) || permissions.canManageBiz(u, d.bizId());
    }

    // ---- upload

    /** What an upload was read into: its slide size (0 by 0 for Excel), its slide or sheet count, and how to save its rows. */
    private record Read(int width, int height, int pages, LongConsumer rows) {}

    private DeckView store(UserPrincipal u, Long deckId, long bizId, Long goalId, String expectedKind, MultipartFile file) {
        String name = fileName(file);
        String kind = name.toLowerCase(Locale.ROOT).endsWith(".xlsx") ? XLSX : PPTX;
        if (expectedKind != null && !expectedKind.equals(kind)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "OTHER_KIND",
                    kind.equals(XLSX) ? "PPT 기획서입니다. 엑셀은 새 기획서로 올려 주세요." : "엑셀 기획서입니다. PPT는 새 기획서로 올려 주세요.");
        }
        if (kind.equals(XLSX) && file.getSize() > MAX_XLSX_BYTES) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "TOO_BIG", "엑셀은 한 파일에 30MB까지 올립니다.");
        }
        Received in;
        try {
            in = blobs.receive(file.getInputStream());
        } catch (IOException e) {
            throw storeFailed(e);
        }
        try {
            Read read = kind.equals(XLSX) ? readWorkbook(name, in) : readSlides(name, in);
            long versionId = tx.execute(s -> {
                Instant now = clock.instant();
                long id = deckId != null ? deckId : repo.insertDeck(bizId, title(name), kind, goalId, u.id(), now);
                repo.lockDeck(id);
                if (deckId != null) deck(deckId); // deleted meanwhile?
                repo.touchBlob(in.sha256(), in.size(), now);
                long vid = repo.insertVersion(id, repo.nextVersion(id), name, in.sha256(), in.size(), read.width(), read.height(), read.pages(),
                        u.id(), now);
                read.rows().accept(vid);
                try {
                    blobs.keep(in);
                } catch (IOException e) {
                    throw storeFailed(e);
                }
                return vid;
            });
            if (kind.equals(PPTX)) drawer.submit(versionId);
            DeckRepository.VersionRow v = repo.version(versionId).orElseThrow();
            return view(u, v.deckId(), v.version());
        } finally {
            blobs.discard(in);
        }
    }

    private Read readSlides(String name, Received in) {
        Dimension size;
        List<DeckReader.Slide> slides;
        try (DeckReader r = DeckReader.open(in.temp(), fonts.family())) {
            size = r.size();
            slides = r.slides();
        } catch (DeckReader.Unreadable | RuntimeException e) {
            log.info("A 기획서 upload could not be read: {}", name, e);
            throw new ApiException(HttpStatus.BAD_REQUEST, "BAD_PPT",
                    "PPT 파일을 열 수 없습니다. 암호나 DRM이 걸려 있으면 풀고, PowerPoint에서 다시 저장해 올려 주세요.");
        }
        if (slides.isEmpty()) throw new ApiException(HttpStatus.BAD_REQUEST, "NO_SLIDES", "슬라이드가 없는 파일입니다.");
        if (slides.size() > MAX_SLIDES) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "TOO_MANY_SLIDES", "슬라이드는 한 파일에 " + MAX_SLIDES + "장까지 올립니다.");
        }
        return new Read(size.width, size.height, slides.size(), vid -> {
            for (DeckReader.Slide sl : slides) {
                repo.insertSlide(vid, sl.no(), sl.title(), sl.body(), sl.notes(), json.writeValueAsString(sl.boxes()), sl.hidden());
            }
        });
    }

    private Read readWorkbook(String name, Received in) {
        boolean got;
        try {
            got = workbooks.tryAcquire(60, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            got = false;
        }
        if (!got) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "BUSY", "다른 엑셀을 읽는 중입니다. 잠시 뒤 다시 올려 주세요.");
        List<WorkbookReader.Sheet> sheets;
        try {
            sheets = WorkbookReader.read(in.temp());
        } catch (DeckReader.Unreadable | RuntimeException e) {
            log.info("A 기획서 upload could not be read: {}", name, e);
            throw new ApiException(HttpStatus.BAD_REQUEST, "BAD_XLSX",
                    "엑셀 파일을 열 수 없습니다. 암호나 DRM이 걸려 있으면 풀고, 엑셀에서 다시 저장해 올려 주세요.");
        } finally {
            workbooks.release();
        }
        if (sheets.isEmpty()) throw new ApiException(HttpStatus.BAD_REQUEST, "NO_SHEETS", "시트가 없는 파일입니다.");
        return new Read(0, 0, sheets.size(), vid -> {
            for (WorkbookReader.Sheet sh : sheets) {
                repo.insertSheet(vid, sh.no(), sh.name(), sh.hidden(), sh.rows(), sh.cols(), sh.truncated(), json.writeValueAsString(sh.grid()));
            }
        });
    }

    private static String fileName(MultipartFile file) {
        String raw = file.getOriginalFilename() == null ? "" : file.getOriginalFilename();
        String name = raw.substring(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1).strip();
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".ppt") || lower.endsWith(".pps")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "OLD_PPT", "예전 형식(.ppt)입니다. PowerPoint에서 .pptx로 저장해 올려 주세요.");
        }
        if (lower.endsWith(".xls")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "OLD_XLS", "예전 형식(.xls)입니다. 엑셀에서 .xlsx로 저장해 올려 주세요.");
        }
        if (lower.endsWith(".xlsm")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "MACRO_XLS", "매크로가 든 엑셀(.xlsm)은 받지 않습니다. 엑셀에서 .xlsx로 저장해 올려 주세요.");
        }
        if (!lower.endsWith(".pptx") && !lower.endsWith(".xlsx")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "NOT_PLAN", "PowerPoint(.pptx)나 엑셀(.xlsx) 파일을 올려 주세요.");
        }
        return name.length() > 200 ? name.substring(name.length() - 200) : name;
    }

    private static String title(String fileName) {
        String t = fileName.substring(0, fileName.lastIndexOf('.')).strip();
        return t.isEmpty() ? "기획서" : t;
    }

    // ---- reads

    private DeckRepository.DeckRow deck(long id) {
        return repo.deck(id).orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "기획서를 찾을 수 없습니다."));
    }

    private static DeckRepository.VersionRow pick(List<DeckRepository.VersionRow> all, Integer version) {
        if (all.isEmpty()) throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "기획서에 올린 파일이 없습니다.");
        if (version == null) return all.getLast();
        return all.stream().filter(v -> v.version() == version).findFirst()
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "기획서의 " + version + "판이 없습니다."));
    }

    private static VersionView view(DeckRepository.VersionRow v) {
        return new VersionView(v.version(), v.fileName(), v.size(), v.slides(), v.uploadedBy(), v.uploadedAt());
    }

    private static String state(DeckRepository.SlideRow s) {
        return s.image() != null ? "READY" : s.failed() ? "FAILED" : "DRAWING";
    }

    private static ApiException storeFailed(IOException e) {
        log.error("Could not store a 기획서", e);
        return new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "UPLOAD_FAILED", "파일을 저장하지 못했습니다. 다시 올려 주세요.");
    }
}
