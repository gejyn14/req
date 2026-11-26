package req.meta;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

class LinkTypeTest {

    @Test
    void impactTravelsDownRequirementsAndUpUses() {
        for (LinkType t : List.of(LinkType.GOAL_REQ, LinkType.REFINES, LinkType.REQ_ITEM, LinkType.MAPS, LinkType.TESTS, LinkType.DESCRIBES)) {
            assertThat(t.impact()).as(t.name()).isEqualTo(LinkType.Impact.DOWNSTREAM);
        }
        assertThat(LinkType.USES.impact()).isEqualTo(LinkType.Impact.UPSTREAM);
        assertThat(LinkType.ERD_REL.impact()).isEqualTo(LinkType.Impact.NONE);
    }

    @Test
    void usesAllowsScreenToProgramButNotScreenToTable() {
        assertThat(LinkType.USES.allows(ItemType.SCREEN, ItemType.PROGRAM)).isTrue();
        assertThat(LinkType.USES.allows(ItemType.SCREEN, ItemType.TABLE)).isFalse();
        assertThat(LinkType.USES.allows(ItemType.PROGRAM, ItemType.TABLE)).isTrue();
        assertThat(LinkType.USES.allows(ItemType.PROGRAM, ItemType.INTERFACE)).isTrue();
    }

    @Test
    void reqItemTargetsDeliverablesAndChildrenOnly() {
        assertThat(LinkType.REQ_ITEM.allows(ItemType.BA_REQ, ItemType.SCREEN_IO)).isTrue();
        assertThat(LinkType.REQ_ITEM.allows(ItemType.BA_REQ, ItemType.SCREEN)).isTrue();
        assertThat(LinkType.REQ_ITEM.allows(ItemType.BA_REQ, ItemType.BIZ_REQ)).isFalse();
    }

    @Test
    void testsRejectsUnitTestOnUnitTest() {
        assertThat(LinkType.TESTS.allows(ItemType.UNIT_TEST, ItemType.UNIT_TEST)).isFalse();
        assertThat(LinkType.TESTS.allows(ItemType.SCREEN, ItemType.UNIT_TEST)).isTrue();
    }

    @Test
    void aBaRequirementNamesAProcessSpecWhichDescribesProgramsAndIsNotUnitTested() {
        assertThat(LinkType.REQ_ITEM.allows(ItemType.BA_REQ, ItemType.PROCESS)).isTrue();
        assertThat(LinkType.DESCRIBES.allowedPairs()).containsExactly(new LinkType.Pair(ItemType.PROCESS, ItemType.PROGRAM));
        assertThat(LinkType.DESCRIBES.lateral()).isFalse();
        assertThat(LinkType.DESCRIBES.forwardLabel()).isEqualTo("구현 프로그램");
        assertThat(LinkType.DESCRIBES.reverseLabel()).isEqualTo("프로세스명세서");
        assertThat(LinkType.USES.allows(ItemType.PROCESS, ItemType.PROGRAM)).isFalse();
        assertThat(LinkType.TESTS.allows(ItemType.PROCESS, ItemType.UNIT_TEST)).isFalse();
        assertThat(LinkType.TESTS.allows(ItemType.PROGRAM, ItemType.UNIT_TEST)).isTrue();
    }

    @Test
    void goalReqAllowsOneIncoming() {
        assertThat(LinkType.GOAL_REQ.maxIncomingPerTarget()).isEqualTo(1);
        assertThat(LinkType.REFINES.maxIncomingPerTarget()).isNull();
    }

    @Test
    void erdRelIsLateralAndSameKindOnly() {
        assertThat(LinkType.ERD_REL.lateral()).isTrue();
        assertThat(LinkType.ERD_REL.allows(ItemType.ENTITY, ItemType.ENTITY)).isTrue();
        assertThat(LinkType.ERD_REL.allows(ItemType.ENTITY, ItemType.TABLE)).isFalse();
    }
}
