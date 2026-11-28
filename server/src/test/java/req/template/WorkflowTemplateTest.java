package req.template;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.meta.BaReqStatus;
import req.meta.BizReqStatus;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import tools.jackson.databind.JsonNode;

/** P1: the statuses of 현업 and BA 요구사항 are fixed by code; the others stay the admin's. */
class WorkflowTemplateTest extends IntegrationTest {

    @Autowired TemplateService templates;
    @Autowired ProjectService projects;

    private static final UserPrincipal ADMIN = new UserPrincipal(1, "admin", "관리자", Role.ADMIN, Set.of(), false);

    private long newProject(Long copyFrom) {
        return projects.createProject("W" + UUID.randomUUID().toString().substring(0, 8), "흐름", copyFrom);
    }

    @Test
    void theTwoWorkflowTypesHaveTheEnumsLabels() {
        long p = newProject(null);
        assertThat(templates.resolve(p, ItemType.BIZ_REQ, null).statuses()).containsExactly("작성중", "제출", "분석중", "반영완료", "반려")
                .isEqualTo(BizReqStatus.labels());
        assertThat(templates.resolve(p, ItemType.BA_REQ, null).statuses()).containsExactly("작성중", "확인요청", "확인완료", "보완요청")
                .isEqualTo(BaReqStatus.labels());
        long boot = jdbc.sql("select id from project where code = 'SWJ'").query(Long.class).single();
        assertThat(templates.resolve(boot, ItemType.BIZ_REQ, null).statuses()).isEqualTo(BizReqStatus.labels());
        assertThat(templates.resolve(boot, ItemType.BA_REQ, null).statuses()).isEqualTo(BaReqStatus.labels());
    }

    @Test
    void theAdminCannotChangeThemButStillChangesTheOthers() {
        long p = newProject(null);
        for (ItemType t : List.of(ItemType.BIZ_REQ, ItemType.BA_REQ)) {
            assertThatThrownBy(() -> templates.setStatuses(ADMIN, p, t, List.of("열림", "닫힘")))
                    .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("WORKFLOW_STATUSES"));
        }
        assertThat(templates.resolve(p, ItemType.BIZ_REQ, null).statuses()).isEqualTo(BizReqStatus.labels());
        templates.setStatuses(ADMIN, p, ItemType.GOAL, List.of("열림", "닫힘"));
        assertThat(templates.resolve(p, ItemType.GOAL, null).statuses()).containsExactly("열림", "닫힘");
    }

    @Test
    void aCopiedProjectGetsTheFixedLists() {
        long a = newProject(null);
        jdbc.sql("update template set statuses = '[\"옛 상태\"]'::jsonb where project_id = ? and item_type = 'BA_REQ'").param(a).update();
        long b = newProject(a);
        assertThat(templates.resolve(b, ItemType.BA_REQ, null).statuses()).isEqualTo(BaReqStatus.labels());
    }

    @Test
    void metaSaysWhichTypesHaveAWorkflow() {
        JsonNode types = admin().get("/api/meta").json().path("itemTypes");
        List<String> workflow = new java.util.ArrayList<>();
        for (JsonNode t : types) if (t.path("workflow").asBoolean()) workflow.add(t.path("code").asString());
        assertThat(workflow).containsExactlyInAnyOrder("BIZ_REQ", "BA_REQ");
        assertThat(types).allSatisfy(t -> assertThat(t.has("workflow")).isTrue());
    }

    @Test
    void metaNamesEachDeliverablesDoneStatus() {
        JsonNode types = admin().get("/api/meta").json().path("itemTypes");
        for (JsonNode t : types) {
            boolean deliverable = t.path("kind").asString().equals("DELIVERABLE");
            assertThat(t.path("done").isNull() ? null : t.path("done").asString()).as(t.path("code").asString()).isEqualTo(deliverable ? "작성완료" : null);
        }
    }
}
