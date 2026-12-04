package req.owner;

import java.util.List;
import java.util.Map;
import req.meta.ItemType;
import req.owner.OwnerPage.Spec;

/**
 * An RFP 요구사항 as the home of its work: the item with its 담당자, its 명세 (hung from it, or refining its 요청) with the
 * 요청 behind each ({@code grounds}, by 명세 id), its 요청 and IT 요건, the 업무 규칙 its 명세 are written under or reach,
 * what its 명세 reach by type ({@code impact}), and what waits on the reader.
 */
public record GoalPage(Goal goal, List<Spec> specs, Map<Long, List<Ref>> grounds, List<Row> requests, List<Row> its, List<Rule> rules,
        List<Count> impact, Todo todo) {

    public record Goal(long id, String code, String name, String status, List<String> owners) {}

    /** An RFP 요구사항 in the cards of the list: how many 명세 it has and how many are 확인완료, and its 요청, IT 요건 and 기획서. */
    public record Card(long id, String code, String name, String status, List<String> owners, long specs, long confirmed, long requests,
            long its, long decks) {}

    public record Row(long id, String code, String name, String status, Long bizId) {}

    public record Ref(long id, String code) {}

    /** {@code kind}: 신규 or 변경 (a 명세 reaches it). */
    public record Rule(long id, String code, String name, String kind) {}

    public record Count(ItemType type, long count) {}

    /**
     * {@code toConfirm}: its 명세 whose 확인요청 asks the reader; {@code toRevise}: those sent back (보완요청); {@code openThreads}:
     * the open comment threads on its 명세.
     */
    public record Todo(long toConfirm, long toRevise, long openThreads) {}
}
