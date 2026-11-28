package req.comment;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.change.Cause;
import req.change.Change;
import req.change.ChangeLog;
import req.comment.CommentRepository.CommentRow;
import req.comment.CommentRepository.ItemInfo;
import req.comment.CommentRepository.ListQuery;
import req.comment.CommentRepository.ThreadRow;
import req.common.ApiException;
import req.item.ItemDto;
import req.item.ItemService;
import req.item.ItemsChangedEvent;
import req.item.ReasonGiven;
import req.meta.ItemType;
import req.project.Permissions;
import req.template.TemplateRepository;
import req.template.TemplateRepository.TemplateRow;

/**
 * Comment threads on an item's row, on one of its cells or on a text range of its document, with replies, @-mentions,
 * resolve and reopen.
 *
 * <p>Rules: every signed-in role may read and comment. Only its author edits or deletes a comment (delete is soft). The
 * thread's creator, those who may edit the item ({@link ItemService#canEdit}) and ADMIN resolve and reopen. A thread
 * whose comments are all deleted is gone for clients; threads of a deleted item (or of a child of a deleted parent) are
 * left out of counts and the list panel until it is restored. Who may rewrite the item moves a range thread's anchor
 * when its words are written again ({@link #moveAnchor}).
 *
 * <p>Each change runs in one transaction holding the item's comment lock, queues a {@link Change.Commented} or
 * {@link Change.Resolved} (a move of an anchor queues none), reads the item's open counts there and publishes a
 * {@link CommentsChangedEvent} after commit.
 */
@Service
public class CommentService {

    /** The counts key of row threads. */
    public static final String ROW = "_row";
    public static final int MAX_BODY = 10_000;
    /** Threads the list panel shows at most. */
    public static final int PANEL_LIMIT = 200;
    private static final Logger log = LoggerFactory.getLogger(CommentService.class);

    private final CommentRepository repo;
    private final ItemService items;
    private final TemplateRepository templates;
    private final Mentions mentions;
    private final ApplicationEventPublisher events;
    private final ChangeLog changes;
    private final Clock clock;
    private final TransactionTemplate tx;

    public CommentService(CommentRepository repo, ItemService items, TemplateRepository templates, Mentions mentions,
            ApplicationEventPublisher events, ChangeLog changes, Clock clock, PlatformTransactionManager txManager) {
        this.repo = repo;
        this.items = items;
        this.templates = templates;
        this.mentions = mentions;
        this.events = events;
        this.changes = changes;
        this.clock = clock;
        this.tx = new TransactionTemplate(txManager);
    }

    // ---- changes

    /** A new thread with its first comment; a null {@code field} is a row comment. */
    public ThreadView create(UserPrincipal u, long itemId, String field, String body) {
        return start(u, itemId, field, null, body);
    }

    /** A new thread on a text range of the item's co-edited document; only a type whose template has a document takes one. */
    public ThreadView createOnRange(UserPrincipal u, long itemId, RangeAnchor anchor, String body) {
        return start(u, itemId, null, anchor, body);
    }

    private ThreadView start(UserPrincipal u, long itemId, String field, RangeAnchor anchor, String body) {
        String text = body(body);
        return tx.execute(status -> {
            ItemInfo item = liveItem(itemId);
            if (field != null && !items.hasCell(item.projectId(), item.type(), item.bizId(), field)) {
                throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_FIELD", "이 항목에 없는 칸입니다: " + field);
            }
            if (anchor != null && !templates.template(item.projectId(), item.type(), false).map(TemplateRow::document).orElse(false)) {
                throw RangeAnchor.invalid("이 항목에는 문서가 없습니다.");
            }
            repo.lockItem(itemId);
            Instant now = clock.instant();
            List<Long> mentioned = mentions.extract(text);
            long threadId = repo.insertThread(item.projectId(), itemId, field, anchor, u.id(), now);
            long commentId = repo.insertComment(threadId, u.id(), text, mentioned, now);
            queue(u, item, now, new Change.Commented(itemId, threadId, commentId, Change.CommentKind.THREAD, mentioned, anchor != null));
            changed(item);
            return repo.view(threadId).orElseThrow();
        });
    }

    public CommentView reply(UserPrincipal u, long threadId, String body) {
        String text = body(body);
        return tx.execute(status -> {
            ThreadRow t = repo.thread(threadId).orElseThrow(CommentService::threadNotFound);
            ItemInfo item = liveItem(t.itemId());
            repo.lockItem(t.itemId());
            if (!repo.hasLiveComment(threadId)) throw threadNotFound();
            Instant now = clock.instant();
            List<Long> mentioned = mentions.extract(text);
            long id = repo.insertComment(threadId, u.id(), text, mentioned, now);
            queue(u, item, now, new Change.Commented(item.id(), threadId, id, Change.CommentKind.REPLY, mentioned, t.anchor() != null));
            changed(item);
            return repo.commentView(id).orElseThrow();
        });
    }

    /** Author only. */
    public CommentView edit(UserPrincipal u, long commentId, String body) {
        String text = body(body);
        return tx.execute(status -> {
            CommentRow c = ownComment(u, commentId, false);
            ThreadRow t = repo.thread(c.threadId()).orElseThrow(CommentService::threadNotFound);
            ItemInfo item = repo.item(t.itemId()).orElseThrow(CommentService::itemNotFound);
            repo.lockItem(item.id());
            Instant now = clock.instant();
            List<Long> mentioned = mentions.extract(text);
            repo.updateBody(commentId, text, mentioned, now);
            List<Long> added = new ArrayList<>(mentioned);
            added.removeAll(c.mentions());
            queue(u, item, now, new Change.Commented(item.id(), c.threadId(), commentId, Change.CommentKind.EDIT, added, t.anchor() != null));
            changed(item);
            return repo.commentView(commentId).orElseThrow();
        });
    }

    /** Author only; soft. */
    public void delete(UserPrincipal u, long commentId) {
        tx.executeWithoutResult(status -> {
            CommentRow c = ownComment(u, commentId, false);
            ItemInfo item = itemOfThread(c.threadId());
            repo.lockItem(item.id());
            Instant now = clock.instant();
            repo.softDelete(commentId, now);
            queue(u, item, now, new Change.Commented(item.id(), c.threadId(), commentId, Change.CommentKind.DELETE, List.of(), false));
            changed(item);
        });
    }

    /**
     * The thread's words were written again (a join, a heading, a restored version) and the side that did it found them:
     * the anchor moves there if it is still {@code from}. Whoever may rewrite the document may move it, not its author as
     * such; the quote never changes. Already at {@code to}: nothing to do. Elsewhere: 409 STALE_ANCHOR with the anchor it
     * has, as when two sides move it at once. A move tells the item's lists to load its threads again and is not a change
     * of the item: no note, no history.
     */
    public ThreadView moveAnchor(UserPrincipal u, long threadId, RangeAnchor from, RangeAnchor to) {
        return tx.execute(status -> {
            ThreadRow t = repo.thread(threadId).orElseThrow(CommentService::threadNotFound);
            ItemInfo item = liveItem(t.itemId());
            repo.lockItem(item.id());
            if (!repo.hasLiveComment(threadId)) throw threadNotFound();
            if (!items.canRewrite(u, item.id())) throw Permissions.forbidden();
            RangeAnchor now = repo.thread(threadId).orElseThrow(CommentService::threadNotFound).anchor(); // as of the lock
            if (now == null) throw RangeAnchor.invalid("문서의 글에 단 댓글이 아닙니다.");
            if (!now.quote().equals(to.quote())) throw RangeAnchor.invalid("댓글을 단 글은 바꿀 수 없습니다.");
            if (now.samePlace(to)) return repo.view(threadId).orElseThrow();
            if (!now.samePlace(from)) {
                throw new ApiException(HttpStatus.CONFLICT, "STALE_ANCHOR", "그 사이에 다른 사람이 이 댓글의 위치를 고쳤습니다.", Map.of("anchor", now));
            }
            repo.setAnchor(threadId, to);
            changed(item);
            return repo.view(threadId).orElseThrow();
        });
    }

    public ThreadView resolve(UserPrincipal u, long threadId) {
        return setResolved(u, threadId, true);
    }

    public ThreadView reopen(UserPrincipal u, long threadId) {
        return setResolved(u, threadId, false);
    }

    private ThreadView setResolved(UserPrincipal u, long threadId, boolean resolved) {
        return tx.execute(status -> {
            ThreadRow t = repo.thread(threadId).orElseThrow(CommentService::threadNotFound);
            repo.lockItem(t.itemId());
            if (!repo.hasLiveComment(threadId)) throw threadNotFound();
            if (t.createdBy() != u.id() && u.role() != Role.ADMIN && !items.canEdit(u, t.itemId())) throw Permissions.forbidden();
            t = repo.thread(threadId).orElseThrow(CommentService::threadNotFound); // as of the lock
            if ((t.resolvedAt() != null) != resolved) {
                Instant now = clock.instant();
                repo.setResolved(threadId, resolved ? now : null, resolved ? u.id() : null);
                ItemInfo item = repo.item(t.itemId()).orElseThrow(CommentService::itemNotFound);
                queue(u, item, now, new Change.Resolved(item.id(), threadId, resolved));
                changed(item);
            }
            return repo.view(threadId).orElseThrow();
        });
    }

    // ---- what hangs on a comment (its attachments)

    /** Where a comment is: what its attachments need. */
    public record CommentPlace(long commentId, long projectId, long itemId) {}

    /**
     * The live comment {@code u} wrote ({@code adminToo}: or any comment, for ADMIN): 404 when it is missing or deleted,
     * 403 otherwise. The check alone, for a refusal before work that should not start for nothing.
     */
    public CommentPlace requireOwn(UserPrincipal u, long commentId, boolean adminToo) {
        return tx.execute(status -> {
            CommentRow c = ownComment(u, commentId, adminToo);
            ItemInfo item = itemOfThread(c.threadId());
            return new CommentPlace(c.id(), item.projectId(), item.id());
        });
    }

    /**
     * {@link #requireOwn} in the caller's open transaction, for a change to what hangs on the comment: the comment row
     * stays locked (no edit or delete meanwhile) and its item's comment lock held until that transaction ends, and after
     * commit the item's lists hear that its comments changed, so the threads shown load again.
     */
    public CommentPlace lockOwn(UserPrincipal u, long commentId, boolean adminToo) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("lockOwn needs a transaction");
        CommentRow c = ownComment(u, commentId, adminToo);
        ItemInfo item = itemOfThread(c.threadId());
        repo.lockItem(item.id());
        changed(item);
        return new CommentPlace(c.id(), item.projectId(), item.id());
    }

    // ---- reads

    /** The item's threads (open and resolved) that have a comment not deleted, oldest first. 404 for no such item. */
    public List<ThreadView> forItem(long itemId) {
        repo.item(itemId).orElseThrow(CommentService::itemNotFound);
        return repo.forItem(itemId);
    }

    /**
     * The list panel: the {@value #PANEL_LIMIT} threads of the list (project, type, optionally one parent) with the newest
     * activity, newest first. {@code resolved} null for both states; {@code mentionedUserId} keeps the threads with a
     * comment mentioning that user.
     */
    public List<ThreadView> forList(long projectId, ItemType type, Long parentId, Boolean resolved, Long mentionedUserId) {
        return repo.forList(new ListQuery(projectId, type, parentId, resolved, mentionedUserId, PANEL_LIMIT));
    }

    /**
     * The open threads of a list's live items, by item id, then field ({@value #ROW} for row threads). One query. A
     * {@code parentId} narrows it to that parent's children (a child list under one parent); null counts the whole type.
     */
    public Map<Long, Map<String, Integer>> openCounts(long projectId, ItemType type, Long parentId) {
        return repo.openCounts(projectId, type, parentId);
    }

    /** The open threads of each live item among {@code itemIds}, by item, then field; an item without any is left out. */
    public Map<Long, Map<String, Integer>> openCounts(Collection<Long> itemIds) {
        return repo.countsFor(itemIds);
    }

    /** One item's open threads by field; 404 for no such item. */
    public Map<String, Integer> countsFor(long itemId) {
        repo.item(itemId).orElseThrow(CommentService::itemNotFound);
        return repo.countsFor(itemId);
    }

    /**
     * A 산출물 left 작성완료 with a reason (req.flow.Transitions): the reason as the person's row comment, in the batch's
     * transaction, so the two commit together. It tells whoever a new comment of the item tells.
     */
    @EventListener
    public void onReason(ReasonGiven e) {
        create(e.user(), e.itemId(), null, e.comment());
    }

    /** A restored item gets its counts back on every list showing it (the lists had dropped the row). */
    @EventListener
    public void onItems(ItemsChangedEvent e) {
        try {
            List<ItemDto> changed = e.result().changed();
            if (changed.isEmpty()) return;
            Map<Long, Map<String, Integer>> restored = repo.restoredCounts(changed.stream().map(ItemDto::id).toList(), e.result().batchId());
            for (ItemDto d : changed) {
                Map<String, Integer> counts = restored.get(d.id());
                if (counts != null) events.publishEvent(new CommentsChangedEvent(e.projectId(), d.type(), d.parentId(), d.id(), counts));
            }
        } catch (RuntimeException ex) {
            log.error("Could not push the comment counts of restored items in project {}", e.projectId(), ex);
        }
    }

    // ---- helpers

    /** Trimmed; 1 to {@value #MAX_BODY} characters. */
    static String body(String body) {
        String text = body == null ? "" : body.strip();
        int n = text.codePointCount(0, text.length());
        if (n == 0) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BODY", "댓글 내용을 입력하세요.");
        if (n > MAX_BODY) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BODY", "댓글은 10,000자까지 쓸 수 있습니다.");
        return text;
    }

    private ItemInfo liveItem(long itemId) {
        ItemInfo item = repo.item(itemId).orElseThrow(CommentService::itemNotFound);
        if (!item.live()) throw itemNotFound();
        return item;
    }

    private ItemInfo itemOfThread(long threadId) {
        ThreadRow t = repo.thread(threadId).orElseThrow(CommentService::threadNotFound);
        return repo.item(t.itemId()).orElseThrow(CommentService::itemNotFound);
    }

    /** The live comment, locked; 404 when missing or deleted, 403 when someone else wrote it (and ADMIN may not). */
    private CommentRow ownComment(UserPrincipal u, long commentId, boolean adminToo) {
        CommentRow c = repo.lockComment(commentId).orElseThrow(CommentService::commentNotFound);
        if (c.deletedAt() != null) throw commentNotFound();
        if (c.authorId() != u.id() && !(adminToo && u.role() == Role.ADMIN)) throw Permissions.forbidden();
        return c;
    }

    private void queue(UserPrincipal u, ItemInfo item, Instant now, Change c) {
        changes.append(item.projectId(), Cause.user(u, now), List.of(c));
    }

    /** Reads the item's counts now (under its lock) and publishes them once the transaction commits. */
    private void changed(ItemInfo item) {
        CommentsChangedEvent e = new CommentsChangedEvent(item.projectId(), item.type(), item.parentId(), item.id(), repo.countsFor(item.id()));
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                events.publishEvent(e);
            }
        });
    }

    private static ApiException itemNotFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "항목을 찾을 수 없습니다.");
    }

    private static ApiException threadNotFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "댓글 스레드를 찾을 수 없습니다.");
    }

    private static ApiException commentNotFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "댓글을 찾을 수 없습니다.");
    }
}
