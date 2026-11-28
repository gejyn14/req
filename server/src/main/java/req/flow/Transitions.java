package req.flow;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import req.common.Josa;
import req.meta.ItemType;
import req.template.FieldDef;

/**
 * The 산출물's status moves as data, beside {@link Flow#RULES}: what a move into or out of its type's
 * {@link ItemType#done()} status (작성완료) needs, as Tuleap's workflow conditions do. Pure: no Spring, no SQL. The batch
 * asks it about every status cell a person writes, whichever way the cell came (a cell, the detail page, a paste, a fill,
 * an Excel import), so it is the one place that refuses.
 */
public final class Transitions {

    private Transitions() {}

    /** Which moves a gate holds: into the done status, or out of it. */
    public enum Edge { INTO_DONE, OUT_OF_DONE }

    /** What a move needs: every 필수 칸 filled (and the document, where it is the content), or a reason from the person. */
    public enum Need { FILLED, REASON }

    public record Gate(Edge edge, Need need) {}

    /** 작성완료 means written in full, and leaving it is said out loud: the reason becomes a row comment, as 반려's does. */
    public static final List<Gate> GATES = List.of(new Gate(Edge.INTO_DONE, Need.FILLED), new Gate(Edge.OUT_OF_DONE, Need.REASON));

    /** A refused move: the code and message of the refused cell. */
    public record Refusal(String code, String message) {}

    public static final String BLANK_REQUIRED = "BLANK_REQUIRED";
    public static final String REASON_REQUIRED = "REASON_REQUIRED";
    /** The longest reason, as a 확인요청's 한마디. */
    public static final int REASON_MAX = WorkflowService.NOTE_MAX;

    /** The address and label of an empty document, for the types whose document is their content. */
    static final Flow.Blank DOCUMENT = new Flow.Blank("document", "문서");

    /** The needs of a move of the type's status from {@code from} to {@code to}, either null for none. */
    public static List<Need> needs(ItemType type, String from, String to) {
        String done = type.done();
        if (done == null || Objects.equals(from, to)) return List.of();
        List<Need> out = new ArrayList<>();
        for (Gate g : GATES) {
            boolean holds = switch (g.edge()) {
                case INTO_DONE -> done.equals(to);
                case OUT_OF_DONE -> done.equals(from);
            };
            if (holds) out.add(g.need());
        }
        return out;
    }

    /**
     * Why the move is refused; empty when it may go. {@code fields}: the template fields the item's 업무 sees;
     * {@code filled}: the keys its stored fields hold; {@code documentEmpty}: its document has no text, for a type whose
     * document is its content. {@code reason}: what the person gave, null for none.
     */
    public static Optional<Refusal> refusal(ItemType type, String from, String to, List<FieldDef> fields, Set<String> filled,
            boolean documentEmpty, String reason) {
        for (Need n : needs(type, from, to)) {
            switch (n) {
                case FILLED -> {
                    List<Flow.Blank> blank = new ArrayList<>(Flow.blanks(type, null, fields, filled));
                    if (type.body() == ItemType.Body.DOCUMENT && documentEmpty) blank.add(DOCUMENT);
                    if (!blank.isEmpty()) {
                        return Optional.of(new Refusal(BLANK_REQUIRED, Flow.BLANK + blank.stream().map(Flow.Blank::label).collect(Collectors.joining(", "))
                                + ". 모두 채워야 " + Josa.toward(type.done()) + " 바꿉니다."));
                    }
                }
                case REASON -> {
                    String text = reason == null ? "" : reason.strip();
                    if (text.isEmpty()) {
                        return Optional.of(new Refusal(REASON_REQUIRED, type.done() + "에서 바꾸려면 사유가 필요합니다. 상태 칸이나 상세에서 하나씩 바꾸면 사유를 묻습니다."));
                    }
                    if (text.length() > REASON_MAX) {
                        return Optional.of(new Refusal(REASON_REQUIRED, "사유는 " + String.format("%,d", REASON_MAX) + "자까지 씁니다."));
                    }
                }
            }
        }
        return Optional.empty();
    }

    /** Whether the move posts its reason as a row comment. */
    public static boolean posts(ItemType type, String from, String to) {
        return needs(type, from, to).contains(Need.REASON);
    }

    /** The row comment that carries the reason: "작성완료 해제: …". */
    public static String comment(ItemType type, String reason) {
        return type.done() + " 해제: " + reason.strip();
    }
}
