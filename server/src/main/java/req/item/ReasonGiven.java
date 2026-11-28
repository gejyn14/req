package req.item;

import req.auth.UserPrincipal;

/**
 * A person moved a 산출물 out of 작성완료 with a reason (req.flow.Transitions). Published inside the batch's transaction,
 * before it commits: req.comment posts {@code comment} as the person's row comment there, so the move and its reason
 * commit together or not at all.
 */
public record ReasonGiven(UserPrincipal user, long itemId, String comment) {}
