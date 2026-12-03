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
 * 기획서: PPT files kept as they came, a version per upload. The text of each slide is read while the upload waits; the
 * pictures are drawn after it ({@link DeckDrawer}), and the page shows each slide as it is ready.
 */
@Service
public class DeckService {

    static final int MAX_SLIDES = 500;
    private static final Logger log = LoggerFactory.getLogger(DeckService.class);

    public record VersionView(int version, String fileName, long size, int slides, String uploadedBy, Instant uploadedAt) {}

    /** {@code state}: READY (drawn), DRAWING, or FAILED (could not be drawn). */
    public record SlideView(int no, String title, boolean hidden, String state) {}

    /** A deck with one version's slides ({@code shown}); width and height are that version's slide size in points. */
    public record DeckView(long id, long bizId, String title, boolean canUpload, boolean canDelete, List<VersionView> versions, int shown,
            int width, int height, List<SlideView> slides) {}

    /** A deck in the list, by its newest version. */
    public record DeckSummary(long id, long bizId, String title, int version, int slides, int drawn, String fileName, String uploadedBy,
            Instant uploadedAt) {}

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

    public List<DeckSummary> list(long projectId) {
        projects.biz(projectId); // 404 for an unknown project
        return repo.decks(projectId).stream()
                .map(r -> new DeckSummary(r.id(), r.bizId(), r.title(), r.newest().version(), r.newest().slides(), r.drawn(), r.newest().fileName(),
                        r.newest().uploadedBy(), r.newest().uploadedAt()))
                .toList();
    }

    /** A new deck in the 업무 from its first file. */
    public DeckView create(UserPrincipal u, long projectId, long bizId, MultipartFile file) {
        BizView biz = projects.biz(projectId).stream().filter(b -> b.id() == bizId && b.active()).findFirst()
                .orElseThrow(() -> new ApiException(HttpStatus.BAD_REQUEST, "BAD_BIZ", "없는 업무입니다."));
        if (!permissions.canUploadDeck(u, biz.id())) throw Permissions.forbidden();
        return store(u, null, biz.id(), file);
    }

    /** The deck's next version. */
    public DeckView addVersion(UserPrincipal u, long deckId, MultipartFile file) {
        DeckRepository.DeckRow d = deck(deckId);
        if (!permissions.canUploadDeck(u, d.bizId())) throw Permissions.forbidden();
        return store(u, deckId, d.bizId(), file);
    }

    public DeckView view(UserPrincipal u, long deckId, Integer version) {
        DeckRepository.DeckRow d = deck(deckId);
        List<DeckRepository.VersionRow> all = repo.versions(deckId);
        DeckRepository.VersionRow v = pick(all, version);
        return new DeckView(d.id(), d.bizId(), d.title(), permissions.canUploadDeck(u, d.bizId()), canDelete(u, d),
                all.stream().map(DeckService::view).toList().reversed(), v.version(), v.width(), v.height(),
                repo.slides(v.id()).stream().map(s -> new SlideView(s.no(), s.title(), s.hidden(), state(s))).toList());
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

    private DeckView store(UserPrincipal u, Long deckId, long bizId, MultipartFile file) {
        String name = fileName(file);
        Received in;
        try {
            in = blobs.receive(file.getInputStream());
        } catch (IOException e) {
            throw storeFailed(e);
        }
        try {
            Dimension size;
            List<DeckReader.Slide> slides;
            try (DeckReader r = DeckReader.open(in.temp(), fonts.family())) {
                size = r.size();
                slides = r.slides();
            } catch (DeckReader.Unreadable | RuntimeException e) {
                log.info("A 기획서 upload could not be read: {}", name, e);
                throw new ApiException(HttpStatus.BAD_REQUEST, "BAD_PPT",
                        "PPT 파일을 열 수 없습니다. 암호가 걸려 있으면 풀고, PowerPoint에서 다시 저장해 올려 주세요.");
            }
            if (slides.isEmpty()) throw new ApiException(HttpStatus.BAD_REQUEST, "NO_SLIDES", "슬라이드가 없는 파일입니다.");
            if (slides.size() > MAX_SLIDES) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "TOO_MANY_SLIDES", "슬라이드는 한 파일에 " + MAX_SLIDES + "장까지 올립니다.");
            }
            long versionId = tx.execute(s -> {
                Instant now = clock.instant();
                long id = deckId != null ? deckId : repo.insertDeck(bizId, title(name), u.id(), now);
                repo.lockDeck(id);
                if (deckId != null) deck(deckId); // deleted meanwhile?
                repo.touchBlob(in.sha256(), in.size(), now);
                long vid = repo.insertVersion(id, repo.nextVersion(id), name, in.sha256(), in.size(), size.width, size.height, slides.size(),
                        u.id(), now);
                for (DeckReader.Slide sl : slides) {
                    repo.insertSlide(vid, sl.no(), sl.title(), sl.body(), sl.notes(), json.writeValueAsString(sl.boxes()), sl.hidden());
                }
                try {
                    blobs.keep(in);
                } catch (IOException e) {
                    throw storeFailed(e);
                }
                return vid;
            });
            drawer.submit(versionId);
            DeckRepository.VersionRow v = repo.version(versionId).orElseThrow();
            return view(u, v.deckId(), v.version());
        } finally {
            blobs.discard(in);
        }
    }

    private static String fileName(MultipartFile file) {
        String raw = file.getOriginalFilename() == null ? "" : file.getOriginalFilename();
        String name = raw.substring(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1).strip();
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".ppt") || lower.endsWith(".pps")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "OLD_PPT", "예전 형식(.ppt)입니다. PowerPoint에서 .pptx로 저장해 올려 주세요.");
        }
        if (!lower.endsWith(".pptx")) throw new ApiException(HttpStatus.BAD_REQUEST, "NOT_PPT", "PowerPoint 파일(.pptx)을 올려 주세요.");
        return name.length() > 200 ? name.substring(name.length() - 200) : name;
    }

    private static String title(String fileName) {
        String t = fileName.substring(0, fileName.length() - ".pptx".length()).strip();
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
