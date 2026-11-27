package req.status;

import java.util.List;
import req.status.StatusView.DocCount;
import req.status.StatusView.GapCount;
import req.status.StatusView.StatusCount;

/**
 * The 현황's numbers per 업무, as its tables show them and as a record keeps them: the requirements by status, the 누락
 * 점검 lists by type, and the 산출물 by type with what is 문서화 미완료 and their 구분. 확인율 and 완료율 are read from
 * these, never kept apart.
 */
public record StatusNumbers(List<StatusCount> statuses, List<GapCount> gaps, List<DocCount> documents) {}
