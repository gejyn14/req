package req.matrix;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * What the 추적표 is built from, read in one snapshot: the project's live items (a child only while its parent is
 * live), its GOAL_REQ, GOAL_IT, GOAL_BA, REFINES, REQ_ITEM, TESTS and DESCRIBES links (ends not yet checked), the items with a
 * required field empty or an empty document where the document is the content, the items with an open 영향확인 flag,
 * and every 해당 없음 of the project by item (live or not).
 */
record MatrixSource(List<ItemFact> items, List<LinkFact> links, Set<Long> undocumented, Set<Long> flagged, Map<Long, SetAside> notApplicable) {}

/** A 해당 없음 as stored: why, by whom (a display name), when. */
record SetAside(String reason, String by, Instant at) {}

/** origin is the stored CURRENT or NEW. */
record ItemFact(long id, ItemType type, String code, String name, String status, String origin, Long bizId, Long systemId, Long parentId) {}

record LinkFact(LinkType type, long from, long to) {}
