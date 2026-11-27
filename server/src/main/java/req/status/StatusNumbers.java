package req.status;

import java.util.List;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;
import req.status.StatusView.DocCount;
import req.status.StatusView.GapCount;
import req.status.StatusView.NotApplicableCount;
import req.status.StatusView.ReviewCount;
import req.status.StatusView.StatusCount;

/**
 * The 현황's numbers per 업무, as its tables show them and as a record keeps them: the requirements by status, the 누락
 * 점검 lists by type, the items 요구사항 없는 신규 항목 leaves out for their 해당 없음, and the 산출물 by type with what
 * is 문서화 미완료 and their 구분, and the 산출물 a 현행 분석 wrote with how many a BA confirmed. 확인율, 완료율 and 검토율 are read
 * from these, never kept apart.
 */
public record StatusNumbers(List<StatusCount> statuses, List<GapCount> gaps, List<NotApplicableCount> notApplicable, List<DocCount> documents,
        List<ReviewCount> reviews) {

    /** Only these 업무's numbers (empty: every 업무's); a list the record never kept stays null. */
    public StatusNumbers within(Set<Long> bizIds) {
        if (bizIds.isEmpty()) return this;
        return new StatusNumbers(only(statuses, StatusCount::bizId, bizIds), only(gaps, GapCount::bizId, bizIds),
                only(notApplicable, NotApplicableCount::bizId, bizIds), only(documents, DocCount::bizId, bizIds), only(reviews, ReviewCount::bizId, bizIds));
    }

    private static <T> List<T> only(List<T> counts, Function<T, Long> biz, Set<Long> bizIds) {
        if (counts == null) return null;
        Predicate<T> in = c -> biz.apply(c) != null && bizIds.contains(biz.apply(c));
        return counts.stream().filter(in).toList();
    }
}
