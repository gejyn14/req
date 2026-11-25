package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.item.Batch;
import req.item.FieldEdit;
import req.meta.ItemType;

/**
 * The 현행 lists an admin imports are not the admin's writing: whoever imported an item is not told of its changes, while
 * the person who typed an item in req is.
 */
class ImportNotifyTest extends ImportFixture {

    @Autowired List<LaneHandler> lanes;
    @Autowired ApplicationContext context;

    private UserPrincipal editor;

    @BeforeEach
    void setUp() {
        setUpProject();
        projects.createBiz(project, "IN", "가져오기 업무");
        editor = person(Role.ADMIN);
        drain();
    }

    private UserPrincipal person(Role role) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        if (role != Role.ADMIN) projects.assignBiz(id, Set.of(jdbc.sql("select id from biz where project_id = ? and code = 'IN'")
                .param(project).query(Long.class).single()));
        directory.invalidate(id);
        return directory.principal(id);
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    private void rename(long id) {
        clock.advance(Duration.ofSeconds(1));
        assertThat(items.apply(editor, project, new Batch(List.of(), List.of(new FieldEdit(id, "name", "고친 이름 " + UUID.randomUUID()
                .toString().substring(0, 6))), List.of(), List.of(), List.of())).rejected()).isEmpty();
    }

    /** (kind, item) of the user's notifications in this project, oldest first. */
    private List<List<Object>> notes(UserPrincipal u) {
        return jdbc.sql("select kind, item_id from notification where user_id = ? and project_id = ? order by id")
                .param(u.id()).param(project).query((rs, n) -> List.<Object>of(rs.getString(1), rs.getLong(2))).list();
    }

    @Test
    void anEditOfAnImportedItemDoesNotTellItsImporter_anEditOfATypedItemTellsItsCreator() {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "업무"), row("IN0110", "가져온 화면", "IN")));
        imports.commit(admin, up, req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, "biz")));
        long imported = byCode(ItemType.SCREEN, "IN0110").id();
        long typed = create(ItemType.SCREEN, Map.of("code", "IN0120", "name", "입력한 화면", "biz", "IN"));
        drain();

        rename(imported);
        rename(typed);
        drain();

        assertThat(notes(admin)).containsExactly(List.of("CHANGE", typed));
    }

    @Test
    void anImportThatSetsOwnersTellsNoOwner_aTypedOwnerIsTold() {
        UserPrincipal dev = person(Role.DEV);
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "업무", "담당자"), row("IN0210", "가져온 화면", "IN", dev.login())));
        imports.commit(admin, up, req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, "biz"), map(3, "owner")));
        assertThat(byCode(ItemType.SCREEN, "IN0210").ownerId()).isEqualTo(dev.id());
        long typed = create(ItemType.SCREEN, Map.of("code", "IN0220", "name", "입력한 화면", "biz", "IN", "owner", dev.login()));
        drain();

        assertThat(notes(dev)).containsExactly(List.of("ASSIGNED", typed));
    }
}
