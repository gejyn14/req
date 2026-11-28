package req.attachment;

import java.time.Instant;

/**
 * One attached file, on an item ({@code itemId}) or on a comment ({@code commentId}), never both; neither for a file of
 * the project itself (the print template's logo). {@code removedAt} is
 * set while it is removed (it shows under 삭제된 파일 and can be restored); the file stays on disk. GET
 * /api/attachments/{id} serves it.
 */
public record AttachmentView(long id, Long itemId, Long commentId, String fileName, String contentType, long size, long uploadedBy,
        Instant uploadedAt, Instant removedAt, Long removedBy) {}
