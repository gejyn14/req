package req.matrix;

import req.meta.ItemType;

/**
 * The live 산출물 (and their children) of one type in one 업무 and 현행 시스템 (either null: none), as the 추적표 reads
 * them: how many, how many are 문서화 미완료, and how many the 구분 column calls 신규, 변경 and 현행.
 */
public record ItemTally(Long bizId, Long systemId, ItemType type, int items, int undocumented, int added, int changed, int kept) {}
