package req.inbox;

import java.time.Instant;
import java.util.List;
import req.item.ItemLabel;

/**
 * What a LINKED note holds, as its page lists it: the links one person changed, by the item each landed on, in the order
 * they came. {@code groups} hold the lines the note keeps (its first 50); {@code more} counts the rest.
 */
public record LinkedNote(long id, String summary, Instant at, boolean read, List<Group> groups, int more) {

    /** The item the links landed on (a 컬럼's 테이블), and its lines. */
    public record Group(ItemLabel item, List<Line> lines) {}

    /** "사용 추가" or "C0 관련 요구사항 삭제", and the item at the other end: as it is now, or only its code when it is gone. */
    public record Line(String what, String code, ItemLabel other) {}
}
