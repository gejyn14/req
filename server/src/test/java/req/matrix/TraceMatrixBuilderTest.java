package req.matrix;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import req.matrix.TraceMatrixView.Column;
import req.matrix.TraceMatrixView.NotApplicable;
import req.matrix.TraceMatrixView.Row;
import req.meta.ItemType;
import req.meta.LinkType;

class TraceMatrixBuilderTest {

    private static final Instant AT = Instant.parse("2026-11-25T01:00:00Z");

    private final List<ItemFact> items = new ArrayList<>();
    private final List<LinkFact> links = new ArrayList<>();
    private final Set<Long> undocumented = new HashSet<>();
    private final Set<Long> flagged = new HashSet<>();
    private final Map<Long, SetAside> notApplicable = new HashMap<>();
    private long next = 100;

    private long add(ItemType type, String code, String origin, Long biz, Long parent) {
        long id = next++;
        String status = type.kind() == ItemType.Kind.CHILD ? "" : type.defaultStatuses().get(0);
        items.add(new ItemFact(id, type, code, code + " 이름", status, origin, biz, null, parent));
        return id;
    }

    private long current(ItemType type, String code) {
        return add(type, code, "CURRENT", null, null);
    }

    private long fresh(ItemType type, String code) {
        return add(type, code, "NEW", null, null);
    }

    private long child(ItemType type, String code, long parent, String origin) {
        return add(type, code, origin, null, parent);
    }

    /** An id that is in no item read: a deleted item. */
    private long deleted() {
        return next++;
    }

    private void link(LinkType type, long from, long to) {
        links.add(new LinkFact(type, from, to));
    }

    private TraceMatrixView build() {
        return TraceMatrixBuilder.read(AT, new MatrixSource(items, links, undocumented, flagged, notApplicable)).view();
    }

    private void setAside(long id, String reason) {
        notApplicable.put(id, new SetAside(reason, "BA 한 명", AT));
    }

    private static List<Long> gap(TraceMatrixView v, Gap g) {
        return v.gaps().stream().filter(l -> l.gap() == g).findFirst().orElseThrow().ids();
    }

    private static Row row(Long goal, Long biz, Long ba) {
        return new Row(goal, biz, ba, Map.of(), List.of());
    }

    @Test
    void eachBizRequirementGetsARowPerBaRequirementInCodeOrderThenTheBaRequirementsWithoutOne_underTheGoalTheyHangFrom() {
        long goal = current(ItemType.GOAL, "GOAL-1");
        long h2 = current(ItemType.BIZ_REQ, "REQ-H-2");
        long h1 = current(ItemType.BIZ_REQ, "REQ-H-1");
        long b2 = current(ItemType.BA_REQ, "REQ-B-2");
        long b1 = current(ItemType.BA_REQ, "REQ-B-1");
        long b4 = current(ItemType.BA_REQ, "REQ-B-4");
        long b3 = current(ItemType.BA_REQ, "REQ-B-3");
        link(LinkType.GOAL_REQ, goal, h2);
        link(LinkType.REFINES, h2, b2);
        link(LinkType.REFINES, h2, b1);
        link(LinkType.GOAL_BA, goal, b3);

        TraceMatrixView v = build();

        assertThat(v.at()).isEqualTo(AT);
        assertThat(v.rows()).containsExactly(row(null, h1, null), row(goal, h2, b1), row(goal, h2, b2), row(goal, null, b3),
                row(null, null, b4));
        assertThat(v.items().get(h2).code()).isEqualTo("REQ-H-2");
        assertThat(v.items().get(goal).name()).isEqualTo("GOAL-1 이름");
    }

    @Test
    void aBaRequirementsTargetsFillTheColumnOfTheirTypeAndAChildTheColumnOfItsParent() {
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long s2 = current(ItemType.SCREEN, "SCR-2");
        long s1 = fresh(ItemType.SCREEN, "SCR-1");
        long p1 = current(ItemType.PROGRAM, "PGM-1");
        long t1 = current(ItemType.TABLE, "TBL-1");
        long c1 = child(ItemType.TABLE_COLUMN, "COL-1", t1, "CURRENT");
        long t0 = current(ItemType.TABLE, "TBL-0");
        for (long to : new long[] {s2, s1, p1, c1, t0}) link(LinkType.REQ_ITEM, ba, to);

        TraceMatrixView v = build();

        assertThat(v.columns()).containsExactly(new Column(ItemType.ENTITY, "엔터티"), new Column(ItemType.SCREEN, "화면"),
                new Column(ItemType.PROCESS, "프로세스명세서"), new Column(ItemType.PROGRAM, "프로그램"), new Column(ItemType.INTERFACE, "인터페이스"),
                new Column(ItemType.TABLE, "테이블"), new Column(ItemType.RULE, "업무 규칙"));
        assertThat(v.rows()).hasSize(1);
        assertThat(v.rows().get(0).cells()).isEqualTo(Map.of(ItemType.SCREEN, List.of(s1, s2), ItemType.PROGRAM, List.of(p1),
                ItemType.TABLE, List.of(t0, c1)));
        assertThat(v.items().get(c1).parentId()).isEqualTo(t1);
        assertThat(v.items().get(t1).code()).as("a child's parent is there to name it").isEqualTo("TBL-1");
    }

    @Test
    void theUnitTestsAreTheUnitTestTargetsAndTheTestsOfTheOtherTargetsAChildsThroughItsParent() {
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long ut3 = current(ItemType.UNIT_TEST, "UT-3");
        long ut1 = current(ItemType.UNIT_TEST, "UT-1");
        long ut2 = current(ItemType.UNIT_TEST, "UT-2");
        long ut9 = current(ItemType.UNIT_TEST, "UT-9");
        long p1 = current(ItemType.PROGRAM, "PGM-1");
        long t1 = current(ItemType.TABLE, "TBL-1");
        long c1 = child(ItemType.TABLE_COLUMN, "COL-1", t1, "CURRENT");
        long p9 = current(ItemType.PROGRAM, "PGM-9");
        link(LinkType.REQ_ITEM, ba, ut3);
        link(LinkType.REQ_ITEM, ba, p1);
        link(LinkType.REQ_ITEM, ba, c1);
        link(LinkType.TESTS, p1, ut2);
        link(LinkType.TESTS, p1, ut3);
        link(LinkType.TESTS, t1, ut1);
        link(LinkType.TESTS, p9, ut9);

        Row r = build().rows().get(0);

        assertThat(r.tests()).containsExactly(ut1, ut2, ut3);
        assertThat(r.cells()).doesNotContainKey(ItemType.UNIT_TEST);
    }

    @Test
    void aProcessSpecSitsBetweenItsRequirementAndTheProgramsItDescribesWhichBringTheirTests() {
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long process = current(ItemType.PROCESS, "PRC-1");
        long described = fresh(ItemType.PROGRAM, "PGM-2");
        long both = current(ItemType.PROGRAM, "PGM-1");
        long elsewhere = fresh(ItemType.PROGRAM, "PGM-9");
        long ut = current(ItemType.UNIT_TEST, "UT-1");
        link(LinkType.REQ_ITEM, ba, process);
        link(LinkType.REQ_ITEM, ba, both);
        link(LinkType.DESCRIBES, process, described);
        link(LinkType.DESCRIBES, process, both);
        link(LinkType.DESCRIBES, process, deleted());
        link(LinkType.DESCRIBES, current(ItemType.PROCESS, "PRC-9"), elsewhere);
        link(LinkType.TESTS, described, ut);

        TraceMatrixView v = build();

        Row r = v.rows().get(0);
        assertThat(r.cells()).isEqualTo(Map.of(ItemType.PROCESS, List.of(process), ItemType.PROGRAM, List.of(both, described)));
        assertThat(r.tests()).containsExactly(ut);
        assertThat(gap(v, Gap.NEW_WITHOUT_REQ)).as("a 신규 프로그램 a row reaches through its 프로세스명세서 has its requirement there")
                .doesNotContain(described).contains(elsewhere);
        assertThat(v.items().get(both).origin()).isEqualTo("변경");
        assertThat(v.items().get(described).origin()).isEqualTo("신규");
    }

    @Test
    void aProcessSpecNeedsNoUnitTestOfItsOwnAndARequirementWithProgramsNeedsNoProcessSpec() {
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long process = fresh(ItemType.PROCESS, "PRC-1");
        long program = fresh(ItemType.PROGRAM, "PGM-1");
        long onlyPrograms = current(ItemType.BA_REQ, "REQ-B-2");
        long other = current(ItemType.PROGRAM, "PGM-2");
        link(LinkType.REQ_ITEM, ba, process);
        link(LinkType.DESCRIBES, process, program);
        link(LinkType.REQ_ITEM, onlyPrograms, other);

        TraceMatrixView v = build();

        assertThat(gap(v, Gap.UNTESTED)).containsExactly(program, other);
        assertThat(gap(v, Gap.BA_WITHOUT_DELIVERABLE)).isEmpty();
        assertThat(gap(v, Gap.NEW_WITHOUT_REQ)).isEmpty();
    }

    @Test
    void theOriginOfADeliverableIsItsLabelAndARequirementHasNone() {
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long added = fresh(ItemType.SCREEN, "SCR-1");
        long changed = current(ItemType.SCREEN, "SCR-2");
        long untouched = current(ItemType.SCREEN, "SCR-3");
        long col = child(ItemType.SCREEN_IO, "IO-1", untouched, "NEW");
        link(LinkType.REQ_ITEM, ba, added);
        link(LinkType.REQ_ITEM, ba, changed);
        link(LinkType.REQ_ITEM, ba, col);

        TraceMatrixView v = build();

        assertThat(v.items().get(ba).origin()).isEmpty();
        assertThat(v.items().get(added).origin()).isEqualTo("신규");
        assertThat(v.items().get(changed).origin()).isEqualTo("변경");
        assertThat(v.items().get(untouched).origin()).isEqualTo("현행");
        assertThat(v.items().get(col).origin()).isEqualTo("신규");
    }

    @Test
    void linksToItemsOutsideTheReadAreIgnored() {
        long goneGoal = deleted();
        long goneBa = deleted();
        long goneScreen = deleted();
        long biz = current(ItemType.BIZ_REQ, "REQ-H-1");
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long screen = current(ItemType.SCREEN, "SCR-1");
        link(LinkType.GOAL_REQ, goneGoal, biz);
        link(LinkType.REFINES, biz, goneBa);
        link(LinkType.REQ_ITEM, ba, goneScreen);
        link(LinkType.REQ_ITEM, goneBa, screen);

        TraceMatrixView v = build();

        assertThat(v.rows()).containsExactly(row(null, biz, null), row(null, null, ba));
        assertThat(v.items()).doesNotContainKeys(goneGoal, goneBa, goneScreen);
        assertThat(gap(v, Gap.BIZ_WITHOUT_BA)).containsExactly(biz);
        assertThat(gap(v, Gap.BA_WITHOUT_DELIVERABLE)).containsExactly(ba);
        assertThat(v.items().get(screen)).as("a REQ_ITEM from a deleted BA leaves a 현행 item 현행").isNull();
    }

    @Test
    void requirementsWithNothingUnderThemAreGaps() {
        long h1 = current(ItemType.BIZ_REQ, "REQ-H-1");
        long h2 = current(ItemType.BIZ_REQ, "REQ-H-2");
        long b1 = current(ItemType.BA_REQ, "REQ-B-1");
        long b2 = current(ItemType.BA_REQ, "REQ-B-2");
        long s1 = current(ItemType.SCREEN, "SCR-1");
        link(LinkType.REFINES, h2, b1);
        link(LinkType.REQ_ITEM, b2, s1);

        TraceMatrixView v = build();

        assertThat(gap(v, Gap.BIZ_WITHOUT_BA)).containsExactly(h1);
        assertThat(gap(v, Gap.BA_WITHOUT_DELIVERABLE)).containsExactly(b1);
        assertThat(v.gaps()).extracting(TraceMatrixView.GapList::gap).containsExactly(Gap.values());
        assertThat(v.gaps().get(0).label()).isEqualTo("BA 요구사항 없는 현업 요구사항");
    }

    @Test
    void aNewItemThatNoRowNamesHasNoRequirement() {
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long covered = fresh(ItemType.PROGRAM, "PGM-1");
        long lone = fresh(ItemType.PROGRAM, "PGM-2");
        long oldLone = current(ItemType.PROGRAM, "PGM-3");
        long table = fresh(ItemType.TABLE, "TBL-1");
        long colOfCovered = child(ItemType.TABLE_COLUMN, "COL-1", table, "NEW");
        long ioOfLone = child(ItemType.PROGRAM_IO, "PIO-1", lone, "NEW");
        long testOfCovered = fresh(ItemType.UNIT_TEST, "UT-1");
        long testOfLone = fresh(ItemType.UNIT_TEST, "UT-2");
        long goal = fresh(ItemType.GOAL, "GOAL-1");
        link(LinkType.REQ_ITEM, ba, covered);
        link(LinkType.REQ_ITEM, ba, table);
        link(LinkType.TESTS, covered, testOfCovered);
        link(LinkType.TESTS, lone, testOfLone);

        TraceMatrixView v = build();

        assertThat(gap(v, Gap.NEW_WITHOUT_REQ)).containsExactly(lone, ioOfLone, testOfLone);
        assertThat(gap(v, Gap.NEW_WITHOUT_REQ)).doesNotContain(covered, colOfCovered, testOfCovered, oldLone, goal);
        assertThat(v.items().get(ioOfLone).parentId()).isEqualTo(lone);
    }

    @Test
    void aNewItemSetAsideLeavesTheGapForTheNotApplicableListAndAChildKeepsItsOwnPlace() {
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long kept = fresh(ItemType.SCREEN, "SCR-2");
        long ioOfKept = child(ItemType.SCREEN_IO, "IO-1", kept, "NEW");
        long markedIo = child(ItemType.SCREEN_IO, "IO-2", kept, "NEW");
        long lone = fresh(ItemType.SCREEN, "SCR-1");
        long linked = fresh(ItemType.SCREEN, "SCR-3");
        long old = current(ItemType.SCREEN, "SCR-4");
        link(LinkType.REQ_ITEM, ba, linked);
        setAside(kept, "현행 화면 그대로");
        setAside(markedIo, "기술 항목");
        setAside(linked, "연결 전에 둔 것");
        setAside(old, "현행");
        setAside(deleted(), "지운 항목");

        TraceMatrixView v = build();

        assertThat(gap(v, Gap.NEW_WITHOUT_REQ)).containsExactly(lone, ioOfKept);
        assertThat(v.notApplicable()).extracting(NotApplicable::id).containsExactly(kept, markedIo);
        assertThat(v.notApplicable().get(0).reason()).isEqualTo("현행 화면 그대로");
        assertThat(v.notApplicable().get(0).by()).isEqualTo("BA 한 명");
        assertThat(v.items()).containsKeys(kept, markedIo);
    }

    @Test
    void anItRequirementGetsARowOfItsOwnAfterTheBizAndBaRowsUnderItsGoal() {
        long goal = current(ItemType.GOAL, "GOAL-1");
        long b1 = current(ItemType.BA_REQ, "REQ-B-1");
        long it2 = current(ItemType.IT_REQ, "REQ-IT-2");
        long it1 = current(ItemType.IT_REQ, "REQ-IT-1");
        long pgm = current(ItemType.PROGRAM, "PGM-1");
        long common = fresh(ItemType.PROGRAM, "PGM-2");
        long ut = fresh(ItemType.UNIT_TEST, "UT-1");
        link(LinkType.GOAL_IT, goal, it1);
        link(LinkType.REQ_ITEM, it1, pgm);
        link(LinkType.REQ_ITEM, it1, common);
        link(LinkType.TESTS, common, ut);
        link(LinkType.IT_BA, it2, b1);

        TraceMatrixView v = build();

        assertThat(v.rows()).containsExactly(row(null, null, b1),
                new Row(goal, null, it1, Map.of(ItemType.PROGRAM, List.of(pgm, common)), List.of(ut)), row(null, null, it2));
        assertThat(gap(v, Gap.IT_WITHOUT_DELIVERABLE)).containsExactly(it2);
        assertThat(gap(v, Gap.BA_WITHOUT_DELIVERABLE)).containsExactly(b1);
        assertThat(gap(v, Gap.NEW_WITHOUT_REQ)).as("a 공통 프로그램 an IT 요건 carries has its requirement").doesNotContain(common, ut);
        assertThat(v.items().get(pgm).origin()).isEqualTo("변경");
        assertThat(v.items().get(it1).origin()).isEmpty();
    }

    @Test
    void anItRequirementSetAsideLeavesItsGapForTheNotApplicableListAndABaRequirementCannotBe() {
        long it1 = current(ItemType.IT_REQ, "REQ-IT-1");
        long it2 = current(ItemType.IT_REQ, "REQ-IT-2");
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long screen = fresh(ItemType.SCREEN, "SCR-1");
        setAside(it1, "인프라 구성으로 충족");
        setAside(ba, "잘못 둔 것");
        setAside(screen, "기술 항목");

        TraceMatrixView v = build();

        assertThat(gap(v, Gap.IT_WITHOUT_DELIVERABLE)).containsExactly(it2);
        assertThat(gap(v, Gap.BA_WITHOUT_DELIVERABLE)).containsExactly(ba);
        assertThat(gap(v, Gap.NEW_WITHOUT_REQ)).isEmpty();
        assertThat(v.notApplicable()).extracting(NotApplicable::id, NotApplicable::gap, NotApplicable::reason)
                .containsExactly(tuple(it1, Gap.IT_WITHOUT_DELIVERABLE, "인프라 구성으로 충족"), tuple(screen, Gap.NEW_WITHOUT_REQ, "기술 항목"));
    }

    @Test
    void aChangedOrNewDeliverableOrOneWithAChangedOrNewChildNeedsATest() {
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long changed = current(ItemType.PROGRAM, "PGM-1");
        long tested = fresh(ItemType.SCREEN, "SCR-1");
        long untouched = current(ItemType.PROGRAM, "PGM-2");
        long table = current(ItemType.TABLE, "TBL-1");
        long newCol = child(ItemType.TABLE_COLUMN, "COL-1", table, "NEW");
        long ut = fresh(ItemType.UNIT_TEST, "UT-1");
        long deadTest = deleted();
        long newTest = fresh(ItemType.UNIT_TEST, "UT-2");
        link(LinkType.REQ_ITEM, ba, changed);
        link(LinkType.REQ_ITEM, ba, newTest);
        link(LinkType.TESTS, tested, ut);
        link(LinkType.TESTS, changed, deadTest);

        TraceMatrixView v = build();

        assertThat(gap(v, Gap.UNTESTED)).containsExactly(changed, table);
        assertThat(gap(v, Gap.UNTESTED)).doesNotContain(tested, untouched, newCol, newTest);
    }

    @Test
    void undocumentedAndFlaggedItemsAreListedWhileLive() {
        long screen = current(ItemType.SCREEN, "SCR-1");
        long col = child(ItemType.TABLE_COLUMN, "COL-1", current(ItemType.TABLE, "TBL-1"), "CURRENT");
        long program = current(ItemType.PROGRAM, "PGM-1");
        long gone = deleted();
        undocumented.addAll(List.of(col, screen, gone));
        flagged.addAll(List.of(program, gone));

        TraceMatrixView v = build();

        assertThat(gap(v, Gap.UNDOCUMENTED)).containsExactly(screen, col);
        assertThat(gap(v, Gap.IMPACT)).containsExactly(program);
        assertThat(v.items()).containsKeys(screen, col, program, v.items().get(col).parentId());
    }

    @Test
    void itemsHoldsOnlyWhatRowsAndGapsName() {
        long ba = current(ItemType.BA_REQ, "REQ-B-1");
        long screen = current(ItemType.SCREEN, "SCR-1");
        long quiet = current(ItemType.SCREEN, "SCR-2");
        link(LinkType.REQ_ITEM, ba, screen);

        assertThat(build().items()).containsOnlyKeys(ba, screen).doesNotContainKey(quiet);
    }
}
