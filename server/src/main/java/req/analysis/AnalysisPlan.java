package req.analysis;

import java.util.List;
import java.util.Map;
import req.meta.ItemType;

/**
 * A checked 현행 분석 file: every value canonical (as a cell edit would store it), every 업무 and 현행 시스템 an id, every
 * link a column key and the codes it names. Kept with its run (gzip JSON) until the run is done, so a stopped run goes on
 * from it.
 */
public record AnalysisPlan(String label, List<Planned> items) {

    /**
     * One item. {@code values}: by field address ({@code name}, {@code system}, {@code fields.<key>}); {@code links}: by
     * column key ({@code link:USES:out}), the other ends' codes.
     */
    public record Planned(String where, ItemType type, long bizId, String code, Map<String, Object> values, List<PlannedChild> children,
            Map<String, List<String>> links, PlannedDoc doc) {}

    public record PlannedChild(ItemType type, String code, Map<String, Object> values) {}

    /** {@code hash}: of the markdown, so a rerun with the same document changes nothing. */
    public record PlannedDoc(Map<String, Object> doc, String markdown, List<AnalysisUpload.Ref> refs, String hash) {}
}
