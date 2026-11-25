package req.search;

import req.meta.ItemType;

/**
 * A live item like the text being written, for GET /api/projects/{p}/items/similar. {@code score}, 0 to 1: the mean of
 * the name's and the text's trigram similarity to the item's ({@link SearchService#similar}).
 */
public record SimilarItem(long id, ItemType type, String code, String name, String status, Long bizId, double score) {}
