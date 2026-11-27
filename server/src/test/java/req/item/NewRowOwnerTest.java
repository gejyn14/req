package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/** F15: a row someone makes is theirs to look after, so it shows in their 내 것만 from the start. */
class NewRowOwnerTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private long p;
    private long biz;
    private UserPrincipal ba;
    private UserPrincipal dev;
    private UserPrincipal writer;

    @BeforeEach
    void setUp() {
        p = projects.createProject("OW" + UUID.randomUUID().toString().substring(0, 8), "담당", null);
        biz = projects.createBiz(p, "OWN", "담당 업무").id();
        ba = person(Role.BA);
        dev = person(Role.DEV);
        writer = person(Role.BUSINESS);
    }

    private UserPrincipal person(Role role) {
        String login = uniqueLogin();
        createUser(login, role);
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        if (role != Role.BUSINESS) projects.assignBiz(id, Set.of(biz));
        directory.invalidate(id);
        return directory.principal(id);
    }

    private Long ownerOf(BatchResult r) {
        assertThat(r.rejected()).isEmpty();
        return items.get(r.createdIds().getFirst()).ownerId();
    }

    private Batch create(ItemType type, Map<String, Object> more) {
        Map<String, Object> values = new java.util.HashMap<>(Map.of("name", type.label() + " 하나", "biz", biz));
        values.putAll(more);
        return new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of());
    }

    @Test
    void aNewRowIsItsMakers_unlessAnotherIsNamed_butA현업요구사항WaitsForItsBaAndAnImportNamesNoOne() {
        assertThat(ownerOf(items.apply(ba, p, create(ItemType.BA_REQ, Map.of())))).isEqualTo(ba.id());
        assertThat(ownerOf(items.apply(dev, p, create(ItemType.UNIT_TEST, Map.of())))).isEqualTo(dev.id());
        assertThat(ownerOf(items.apply(ba, p, create(ItemType.PROGRAM, Map.of("owner", dev.id()))))).isEqualTo(dev.id());
        assertThat(ownerOf(items.apply(writer, p, create(ItemType.BIZ_REQ, Map.of())))).isNull();
        assertThat(ownerOf(items.applyImport(ba, p, create(ItemType.BA_REQ, Map.of())))).isNull();
    }
}
