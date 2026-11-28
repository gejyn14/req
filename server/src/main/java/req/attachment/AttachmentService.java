package req.attachment;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.text.Normalizer;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.unit.DataSize;
import org.springframework.web.multipart.MultipartFile;
import req.attachment.AttachmentRepository.AttachmentRow;
import req.attachment.AttachmentRepository.ItemInfo;
import req.attachment.BlobStore.Received;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.comment.CommentService;
import req.comment.CommentService.CommentPlace;
import req.common.ApiErrorHandler;
import req.common.ApiException;
import req.item.ItemDto;
import req.item.ItemService;
import req.item.ItemsChangedEvent;
import req.meta.ItemType;
import req.project.Permissions;

/**
 * Files on items and on comments, of any type, up to {@code req.attachments.max-size} each; and pictures of a project
 * itself ({@link #addToProject}).
 *
 * <p>Rules: every signed-in role reads and opens them. An item takes files from those who may change what it says
 * ({@link ItemService#canRewrite}: the batch's own check, so BUSINESS on its own BIZ_REQ, and no BA on a BIZ_REQ another
 * user wrote); its uploader, those and ADMIN remove and restore them. A comment takes files from its author only (any
 * role may comment); its author and ADMIN remove and restore them. A deleted item, or a child of a deleted parent,
 * takes none and lists none in its counts.
 *
 * <p>An upload streams into a temp file beside the blobs (never into memory), then one transaction upserts the blob's
 * row (holding it, see {@link BlobGc}), inserts the attachment and, last, moves the file into place unless the same bytes
 * are there already. Every add, remove and restore writes a history row on the item (field {@code attachments}; a
 * comment's file names its comment). An item's own also publish the item's count after commit
 * ({@link AttachmentsChangedEvent}); a comment's tell its item's lists that its comments changed. Removing is soft: the
 * file stays on disk while any attachment row refers to it.
 */
@Service
public class AttachmentService {

    /** The name of a file that came without one (or with nothing left once cleaned). */
    static final String NO_NAME = "파일";
    static final int MAX_NAME = 255;
    private static final int MAX_EXTENSION = 16;
    private static final Logger log = LoggerFactory.getLogger(AttachmentService.class);

    /** A file to send: its row and where its bytes are. */
    public record Served(AttachmentView view, String sha256, Path path) {}

    private final AttachmentRepository repo;
    private final BlobStore blobs;
    private final ItemService items;
    private final CommentService comments;
    private final Permissions permissions;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final TransactionTemplate tx;
    private final DataSize maxSize;

    public AttachmentService(AttachmentRepository repo, BlobStore blobs, ItemService items, CommentService comments, Permissions permissions,
            ApplicationEventPublisher events, Clock clock, PlatformTransactionManager txManager,
            @Value("${req.attachments.max-size:200MB}") DataSize maxSize) {
        this.repo = repo;
        this.blobs = blobs;
        this.items = items;
        this.comments = comments;
        this.permissions = permissions;
        this.events = events;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
        this.maxSize = maxSize;
    }

    // ---- changes

    /** A file on the item, for those who may change what it says. 404 for a missing or deleted item, 413 FILE_TOO_LARGE. */
    public AttachmentView addToItem(UserPrincipal u, long itemId, MultipartFile f) {
        liveItem(itemId);
        if (!items.canRewrite(u, itemId)) throw Permissions.forbidden();
        String name = cleanName(f.getOriginalFilename());
        Received r = receive(f);
        try {
            return tx.execute(status -> {
                repo.lockItem(itemId);
                ItemInfo item = liveItem(itemId); // deleted meanwhile?
                if (!items.canRewrite(u, itemId)) throw Permissions.forbidden(); // moved to another 업무 meanwhile?
                AttachmentView v = insert(r, item.projectId(), itemId, null, name, u);
                repo.insertHistory(itemId, u.id(), clock.instant(), v.id(), v.fileName(), null, true);
                changed(item);
                keep(r);
                return v;
            });
        } finally {
            blobs.discard(r);
        }
    }

    /** A file on the comment, for its author only. 404 for a missing or deleted comment, 413 FILE_TOO_LARGE. */
    public AttachmentView addToComment(UserPrincipal u, long commentId, MultipartFile f) {
        if (!permissions.canComment(u)) throw Permissions.forbidden();
        comments.requireOwn(u, commentId, false);
        String name = cleanName(f.getOriginalFilename());
        Received r = receive(f);
        try {
            return tx.execute(status -> {
                CommentPlace c = comments.lockOwn(u, commentId, false);
                AttachmentView v = insert(r, c.projectId(), null, commentId, name, u);
                repo.insertHistory(c.itemId(), u.id(), clock.instant(), v.id(), v.fileName(), commentId, true);
                keep(r);
                return v;
            });
        } finally {
            blobs.discard(r);
        }
    }

    /**
     * A picture of the project itself, on no item or comment (the print template's logo): the caller holds the right to
     * the project's settings. 400 NOT_A_PICTURE for any other file, 413 FILE_TOO_LARGE. No history: no item has it.
     */
    public AttachmentView addToProject(UserPrincipal u, long projectId, MultipartFile f) {
        String name = cleanName(f.getOriginalFilename());
        if (!ContentTypes.of(name).startsWith("image/")) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "NOT_A_PICTURE", "그림 파일(PNG, JPG, GIF, WEBP, BMP)만 올릴 수 있습니다.");
        }
        Received r = receive(f);
        try {
            return tx.execute(status -> {
                AttachmentView v = insert(r, projectId, null, null, name, u);
                keep(r);
                return v;
            });
        } finally {
            blobs.discard(r);
        }
    }

    /** Soft: the file stays and can be restored. A second remove changes nothing. */
    public AttachmentView remove(UserPrincipal u, long id) {
        return setRemoved(u, id, true);
    }

    /** Back on its item or comment. Restoring one that is not removed changes nothing. */
    public AttachmentView restore(UserPrincipal u, long id) {
        return setRemoved(u, id, false);
    }

    private AttachmentView setRemoved(UserPrincipal u, long id, boolean removed) {
        return tx.execute(status -> {
            AttachmentRow first = repo.find(id).orElseThrow(AttachmentService::notFound);
            if (first.itemId() == null && first.commentId() == null) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "PROJECT_FILE", "프로젝트 관리의 인쇄 양식에서 로고를 바꾸거나 지웁니다.");
            }
            if (first.itemId() != null) {
                long itemId = first.itemId();
                repo.lockItem(itemId);
                ItemInfo item = liveItem(itemId);
                AttachmentRow a = repo.lock(id).orElseThrow(AttachmentService::notFound); // as of the lock
                if (a.uploadedBy() != u.id() && u.role() != Role.ADMIN && !items.canRewrite(u, itemId)) throw Permissions.forbidden();
                if ((a.removedAt() != null) != removed) {
                    Instant now = clock.instant();
                    repo.setRemoved(id, removed ? now : null, removed ? u.id() : null);
                    repo.insertHistory(itemId, u.id(), now, id, a.fileName(), null, !removed);
                    changed(item);
                }
            } else {
                CommentPlace c = comments.lockOwn(u, first.commentId(), true);
                AttachmentRow a = repo.lock(id).orElseThrow(AttachmentService::notFound);
                if ((a.removedAt() != null) != removed) {
                    Instant now = clock.instant();
                    repo.setRemoved(id, removed ? now : null, removed ? u.id() : null);
                    repo.insertHistory(c.itemId(), u.id(), now, id, a.fileName(), a.commentId(), !removed);
                }
            }
            return repo.view(id).orElseThrow(AttachmentService::notFound);
        });
    }

    // ---- reads

    /** The item's attachments not removed, newest first. 404 for no such item (a deleted one lists its own). */
    public List<AttachmentView> list(long itemId) {
        return list(itemId, false);
    }

    /** {@code removed}: its removed attachments instead (삭제된 파일). */
    public List<AttachmentView> list(long itemId, boolean removed) {
        repo.item(itemId).orElseThrow(AttachmentService::itemNotFound);
        return repo.forItem(itemId, removed);
    }

    /**
     * The attachments of a list's live items, by item id; items without any are left out. One query. A {@code parentId}
     * narrows it to that parent's children; null counts the whole type.
     */
    public Map<Long, Integer> counts(long projectId, ItemType type, Long parentId) {
        return repo.counts(projectId, type, parentId);
    }

    /** One item's count, for a store of that item alone; 0 when it is deleted. 404 for no such item. */
    public int countFor(long itemId) {
        repo.item(itemId).orElseThrow(AttachmentService::itemNotFound);
        return repo.countFor(itemId);
    }

    /** Removed ones too (삭제된 파일 opens them). 404 for no such attachment, or a file missing on disk. */
    public Served open(long id) {
        AttachmentRow a = repo.find(id).orElseThrow(AttachmentService::notFound);
        Path path = blobs.path(a.sha256());
        if (!Files.isRegularFile(path)) {
            log.error("The file of attachment {} ({}) is missing at {}", id, a.sha256(), path);
            throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "파일을 찾을 수 없습니다.");
        }
        return new Served(repo.view(id).orElseThrow(AttachmentService::notFound), a.sha256(), path);
    }

    public DataSize maxSize() {
        return maxSize;
    }

    /** A restored item gets its count back on every list showing it (the lists had dropped the row). */
    @EventListener
    public void onItems(ItemsChangedEvent e) {
        try {
            List<ItemDto> changed = e.result().changed();
            if (changed.isEmpty()) return;
            Map<Long, Integer> restored = repo.restoredCounts(changed.stream().map(ItemDto::id).toList(), e.result().batchId());
            for (ItemDto d : changed) {
                Integer n = restored.get(d.id());
                if (n != null) events.publishEvent(new AttachmentsChangedEvent(e.projectId(), d.type(), d.parentId(), d.id(), n));
            }
        } catch (RuntimeException ex) {
            log.error("Could not push the attachment counts of restored items in project {}", e.projectId(), ex);
        }
    }

    // ---- helpers

    /**
     * The name as stored and shown: its last path segment, composed (NFC: macOS sends decomposed Hangul), without control
     * or format characters (a bidi override could disguise the extension), at most {@value #MAX_NAME} characters with
     * the extension kept; {@value #NO_NAME} when nothing is left.
     */
    static String cleanName(String name) {
        if (name == null) return NO_NAME;
        String n = Normalizer.normalize(name, Normalizer.Form.NFC);
        n = n.substring(Math.max(n.lastIndexOf('/'), n.lastIndexOf('\\')) + 1);
        var sb = new StringBuilder(n.length());
        n.codePoints().filter(c -> {
            int t = Character.getType(c);
            return t != Character.CONTROL && t != Character.FORMAT;
        }).forEach(sb::appendCodePoint);
        n = sb.toString().strip();
        if (n.isEmpty() || n.equals(".") || n.equals("..")) return NO_NAME;
        if (n.codePointCount(0, n.length()) <= MAX_NAME) return n;
        int dot = n.lastIndexOf('.');
        String ext = dot > 0 && n.codePointCount(dot, n.length()) <= MAX_EXTENSION ? n.substring(dot) : "";
        int keep = MAX_NAME - ext.codePointCount(0, ext.length());
        return n.substring(0, n.offsetByCodePoints(0, keep)) + ext;
    }

    /** The upload in a temp file beside the blobs, after the size check (the multipart limit is the same one). */
    private Received receive(MultipartFile f) {
        if (f.getSize() > maxSize.toBytes()) throw ApiErrorHandler.fileTooLarge(maxSize);
        try {
            return blobs.receive(f.getInputStream());
        } catch (IOException e) {
            throw storeFailed(e);
        }
    }

    /** The blob's row (created, or made recent and held against the GC) and the attachment row. */
    private AttachmentView insert(Received r, long projectId, Long itemId, Long commentId, String name, UserPrincipal u) {
        Instant now = clock.instant();
        repo.upsertBlob(r.sha256(), r.size(), now);
        long id = repo.insert(projectId, itemId, commentId, r.sha256(), name, ContentTypes.of(name), r.size(), u.id(), now);
        return repo.view(id).orElseThrow();
    }

    /** The file into place, the last step before commit while the blob's row is held. */
    private void keep(Received r) {
        try {
            blobs.keep(r);
        } catch (IOException e) {
            throw storeFailed(e);
        }
    }

    private ItemInfo liveItem(long itemId) {
        ItemInfo item = repo.item(itemId).orElseThrow(AttachmentService::itemNotFound);
        if (!item.live()) throw itemNotFound();
        return item;
    }

    /** Reads the item's count now (under its lock) and publishes it once the transaction commits. */
    private void changed(ItemInfo item) {
        var e = new AttachmentsChangedEvent(item.projectId(), item.type(), item.parentId(), item.id(), repo.countFor(item.id()));
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                events.publishEvent(e);
            }
        });
    }

    private static ApiException storeFailed(IOException e) {
        log.error("Could not store an upload", e);
        return new ApiException(HttpStatus.INTERNAL_SERVER_ERROR, "UPLOAD_FAILED", "파일을 저장하지 못했습니다. 다시 올려 주세요.",
                Map.of());
    }

    private static ApiException itemNotFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다.");
    }

    private static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "첨부 파일을 찾을 수 없습니다.");
    }
}
