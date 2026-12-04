package req.owner;

import java.util.List;
import req.auth.Role;
import req.meta.ItemType;
import req.owner.OwnerPage.Spec;

/**
 * Some 업무 (each with those under it) as the place their 원장 is written down: who looks after them, how many of their 명세
 * are 현행, 변경 and 신규, the RFP 요구사항 their 명세 hang from, their 명세 that ask a change without an RFP 요구사항
 * ({@code loose}: small improvements), and their 화면 and 업무 규칙 with the 명세 written under each.
 */
public record BizHome(List<Person> people, Kinds kinds, List<Goal> goals, List<Spec> loose, List<Place> places) {

    public record Person(String name, Role role) {}

    public record Kinds(long current, long changed, long added) {}

    /** {@code specs}: its 명세 in these 업무; {@code confirmed}: those 확인완료. */
    public record Goal(long id, String code, String name, long specs, long confirmed) {}

    /**
     * A 화면 or 업무 규칙: {@code specs} the 명세 written under it; {@code kind} 신규 (made new), 변경 (a requirement links to it,
     * or a 명세 under it asks a change) or 현행.
     */
    public record Place(long id, ItemType type, String code, String name, String kind, long specs) {}
}
