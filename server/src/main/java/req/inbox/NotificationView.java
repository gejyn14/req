package req.inbox;

import java.time.Instant;
import java.util.Map;
import java.util.regex.Pattern;
import req.change.Summary;
import req.common.Josa;
import req.item.ItemLabel;
import req.mention.MentionIndex;

/**
 * One bell entry as the client draws it. The server writes the sentence, so the client keeps no text per kind.
 * {@code opens}: "item", "history" (CHANGE: its 변경 이력), "comments" (MENTION, REPLY, COMMENT), "document" (a TEXT_MENTION in the item's co-edited document, or a
 * MENTION or REPLY in a thread on its text: its 문서 tab), "recheck" (IMPACT: the bell's 영향확인 대기 list),
 * "my-items" (an ASSIGNED note that counts several items: the home's 내 담당 항목) or "links" (LINKED: the links it holds). {@code thread}: the thread of a
 * MENTION or REPLY, else null. {@code changes}: what a CHANGE or IMPACT note's change did ("C0 길이: 없음 → 20 외 2건"), the
 * sentence the 영향확인 shows wherever it is; null when the note does not say.
 */
public record NotificationView(long id, NoteKind kind, ItemLabel item, String summary, int count, Instant at, boolean read, String opens,
        Long thread, String changes) {

    /** A line of a comment as the bell shows it: its chips as their text, cut at {@value #LINE} characters. */
    static final int LINE = 60;
    private static final Pattern CHIP = Pattern.compile("([@#])\\[([^\\[\\]\\r\\n]*)]\\((?:user|item):\\d{1,18}\\)");

    static NotificationView of(InboxRepository.Row r) {
        String changes = r.summary() == null || r.summary().none() ? null : r.summary().text();
        Map<String, Object> d = changes == null ? r.detail() : without(r.detail(), "childCode");
        // a LINKED row counts its notes; its sentence counts the links its lines name
        int told = r.kind() == NoteKind.LINKED && changes != null ? r.summary().lines().size() + r.summary().more() : r.count();
        return new NotificationView(r.id(), r.kind(), r.item(), summary(r.kind(), r.actorName(), r.item().code(), told, d, r.summary()), r.count(),
                r.at(), r.read(), inDocument(r.kind(), r.detail()) ? "document" : r.kind().opens(r.count()).wire,
                r.detail().get("threadId") instanceof Number n ? n.longValue() : null, changes);
    }

    /** A note that names its changes names every child in them, so its sentence names none. */
    private static Map<String, Object> without(Map<String, Object> d, String key) {
        if (!d.containsKey(key)) return d;
        Map<String, Object> out = new java.util.HashMap<>(d);
        out.remove(key);
        return out;
    }

    private static boolean inDocument(NoteKind kind, Map<String, Object> d) {
        return switch (kind) {
            case TEXT_MENTION -> MentionIndex.DOCUMENT.equals(d.get("field"));
            case MENTION, REPLY, COMMENT -> Boolean.TRUE.equals(d.get("document"));
            default -> false;
        };
    }

    /** {@code changes}: what the change did, or null; an IMPACT note names the one value it changed. */
    static String summary(NoteKind kind, String actor, String code, int count, Map<String, Object> d, Summary changes) {
        String times = count > 1 ? " (" + count + "건)" : "";
        String said = d.get("line") instanceof String s ? said(s) : "";
        return switch (kind) {
            case MENTION -> actor + "님이 언급했습니다" + said;
            case REPLY -> actor + "님이 답글을 달았습니다" + said;
            case COMMENT -> actor + "님이 댓글을 달았습니다" + said;
            case CONFIRM_REQUEST -> actor + "님이 확인을 요청했습니다" + said;
            case CONFIRM_RESULT -> yes(d, "undone") ? actor + "님이 " + code + " 확인을 취소했습니다"
                    : !yes(d, "confirmed") ? actor + "님이 보완을 요청했습니다"
                    : yes(d, "closed") ? actor + "님이 확인했습니다 (확인완료)" : actor + "님이 확인했습니다";
            case TEXT_MENTION -> actor + (inDocument(kind, d) ? "님이 문서에서 언급했습니다" : "님이 본문에서 언급했습니다");
            case ASSIGNED -> actor + "님이 나를 " + (count > 1 ? "항목 " + count + "개" : code) + "의 담당자로 정했습니다";
            case IMPACT -> Josa.subject(changed(code, changes)) + " 바뀌었습니다. 내 항목 " + count + "개를 다시 보세요";
            case STATUS -> actor + "님이 " + code + " " + did(label(d.get("from")), label(d.get("to"))) + times;
            // The edit and the reset it caused are two events (FLOW resets in its own pass): no count for them.
            // A coalesced row keeps the newest change's child: the others may have been other children.
            case CHANGE -> yes(d, "reset") ? code + " 내용이 바뀌어 다시 확인해야 합니다"
                    : d.get("items") instanceof Number items && items.intValue() > 1
                    ? actor + "님이 " + code + " 외 " + (items.intValue() - 1) + "개 항목을 바꿨습니다"
                    : yes(d, "deleted") ? actor + "님이 " + code + " 항목을 삭제했습니다" + times
                    : !(d.get("childCode") instanceof String child) ? actor + "님이 " + code + " 내용을 바꿨습니다" + times
                    : count > 1 ? actor + "님이 " + code + " 내용을 바꿨습니다 (" + count + "건, 마지막 " + child + ")"
                    : actor + "님이 " + code + " · " + child + " 내용을 바꿨습니다";
            case CONFIRM_REMINDER -> "확인요청 " + count + "일째 (" + code + ")";
            case IMPACT_REMINDER -> "영향확인 " + count + "일째 (" + code + ")";
            case LINKED -> count > 1 ? actor + "님이 연결 " + count + "건을 바꿨습니다" : actor + "님이 " + code + " 연결을 바꿨습니다";
        };
    }

    /** The item, or its one value the change named ("TBL-00139의 C0 길이"), or its 연결 when a link came or went. */
    private static String changed(String code, Summary changes) {
        if (changes == null || changes.more() > 0 || changes.lines().size() != 1) return code;
        Summary.Line l = changes.lines().getFirst();
        if (l.key().startsWith("link:") || l.key().contains(":link:")) return code + "의 연결";
        return l.to() == null && l.blocks() == null ? code : code + "의 " + l.what();
    }

    private static String said(String line) {
        String s = CHIP.matcher(line).replaceAll("$1$2").strip();
        if (s.isEmpty()) return "";
        return ": " + (s.length() > LINE ? s.substring(0, LINE - 1) + "…" : s);
    }

    /** What a person did to move the status, as the 현업 and BA say it; any other move as the two statuses. */
    private static String did(String from, String to) {
        return switch (to) {
            case "제출" -> from.equals("반려") ? "다시 제출했습니다" : "제출했습니다";
            case "작성중" -> from.equals("제출") ? "제출을 회수했습니다" : moved(from, to);
            case "분석중" -> from.equals("제출") ? "분석을 시작했습니다" : moved(from, to);
            case "반려" -> "반려했습니다";
            case "확인요청" -> "확인을 요청했습니다";
            case "보완요청" -> "보완을 요청했습니다";
            default -> moved(from, to);
        };
    }

    private static String moved(String from, String to) {
        return "상태를 " + from + "에서 " + Josa.toward(to) + " 바꿨습니다";
    }

    private static boolean yes(Map<String, Object> d, String key) {
        return Boolean.TRUE.equals(d.get(key));
    }

    private static String label(Object status) {
        return status == null || status.toString().isEmpty() ? "없음" : status.toString();
    }
}
