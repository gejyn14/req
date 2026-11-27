package req.baseline;

import java.util.Map;

/**
 * 쓰는 것 변경 (GET /api/projects/{p}/baselines/used-changes): the 기준선 compared with (null: none to compare with) and, by
 * 프로그램 id, how many of the 화면, 테이블 and 인터페이스 it uses were added or changed since; a 프로그램 with none is left out.
 */
public record UsedChanges(BaselineView baseline, Map<Long, Integer> counts) {}
