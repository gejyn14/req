package req.search;

import req.link.ItemRef;

/** A comment that matched, on {@code item}. The snippet is raw body text: it may hold mention tokens, which clients render, never as HTML. */
public record CommentHit(long commentId, long threadId, ItemRef item, String parentCode, String snippet) {}
