package req.status;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import req.flow.BuildReader;
import req.matrix.Gap;
import req.meta.ItemType;
import req.template.TemplateService.RequiredRule;

/**
 * GET /api/projects/{p}/status: the 현황 of the chosen 업무 (every 업무 when none is chosen) and 현행 시스템, read at
 * {@code at}. {@code biz}: the rows, in the menu's order. {@code statuses}: the live 현업 and BA 요구사항 by 업무 and
 * status. {@code gaps}: the 추적표's gap items (문서화 미완료 and 영향확인 필요 among them) by kind, 업무 and type, as its
 * 누락 점검 lists them, with {@code gapLabels} in its tab order and {@code gapRules} saying what each counts.
 * {@code notApplicable}: by gap and 업무, the items 요구사항 없는 신규 항목 or 산출물 없는 IT 요건 leaves out for their
 * 해당 없음, as the 추적표 lists them. {@code documents}: the live 산출물 and their children by 업무 and type, with how many are 문서화 미완료 and
 * their 구분. {@code builds}: the live BA 요구사항 and IT 요건 by 업무 and type with their 구현 진행 summed (req.flow.BuildReader),
 * as they are now: no nightly record keeps it. {@code rules}: what 문서화 미완료 counts, per type, and {@code sentences} the same in words. {@code trend}: the last weeks, this one last.
 * {@code recordedSince}: the day the nightly record of these numbers began ({@link StatusRecorder}), null before its
 * first night. {@code then}: the numbers of the point asked to set beside these ({@link ComparePoint}), null when none was.
 */
public record StatusView(Instant at, List<Place> biz, List<StatusCount> statuses, List<GapCount> gaps, List<NotApplicableCount> notApplicable,
        List<DocCount> documents, List<ReviewCount> reviews, List<BuildReader.BuildCount> builds, Map<Gap, String> gapLabels, Map<Gap, String> gapRules, List<RequiredRule> rules,
        Sentences sentences, List<Week> trend, LocalDate recordedSince, Then then) {

    /**
     * How the numbers are counted ({@link StatusRules}): 확인율, 완료율, 구분, 해당 없음 and 검토율; {@code required}: what
     * 문서화 미완료 counts, per type; {@code biz}: per type, what the template of each shown 업무 whose rule differs does to it.
     */
    public record Sentences(String confirm, String done, String origin, String notApplicable, String review, Map<ItemType, String> required,
            Map<ItemType, Map<Long, String>> biz) {}

    /**
     * The 현황 as a record kept it, to set beside now. {@code label}: the point as the page names it (지난주, the day, the
     * 기준선's name); {@code day}: its Seoul day; {@code baselineId}: the 기준선 that took it, null for a night;
     * {@code takenAt}: when the record read its numbers, null when none was kept. {@code biz}: the 업무 the record holds,
     * null for every one. {@code numbers}: what it kept of the asked 업무, null when there is nothing to set beside now, and
     * {@code missing} says why. A field a record kept before it was counted (검토율's {@code reviews}) is null: no record,
     * never zero.
     */
    public record Then(String label, LocalDate day, Long baselineId, Instant takenAt, List<Long> biz, StatusNumbers numbers, String missing) {}

    /** One 업무; id null: the items with none. */
    public record Place(Long id, String name) {}

    public record StatusCount(Long bizId, ItemType type, String status, int count) {}

    public record GapCount(Gap gap, Long bizId, ItemType type, int count) {}

    /** The items {@code gap} leaves out for their 해당 없음 in one 업무. */
    public record NotApplicableCount(Gap gap, Long bizId, int count) {}

    /** One 산출물 type in one 업무: its live items, those 문서화 미완료, and those the 구분 calls 신규, 변경 and 현행. */
    public record DocCount(Long bizId, ItemType type, int items, int undocumented, int added, int changed, int kept) {}

    /** One 산출물 type in one 업무: the live items a 현행 분석 wrote, and those a BA confirmed (검토 완료). 검토율 is their ratio. */
    public record ReviewCount(Long bizId, ItemType type, int items, int reviewed) {}

    /**
     * One week from Monday in Asia/Seoul: the 현업 and BA 요구사항 created in it, the 현업 요구사항 submitted, the BA
     * 요구사항 confirmed. An item counts once a week.
     */
    public record Week(LocalDate monday, int created, int submitted, int confirmed) {}

    /**
     * GET /api/projects/{p}/status/gaps/{gap}?type=: the ids of one gap list's items of the type, built at {@code at}. For
     * 문서화 미완료, {@code required} names the fields each 업무's items must fill (bizId null: the items with none), so the
     * list can show which cell made a row 미완료; empty for the other lists.
     */
    public record GapIds(Instant at, String label, List<Long> ids, List<BizKeys> required) {}

    /** The keys of the required fields the items of one 업무 show. */
    public record BizKeys(Long bizId, List<String> keys) {}
}
