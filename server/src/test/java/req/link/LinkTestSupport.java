package req.link;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.meta.LinkType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/** Shared setup for the link tests: a fresh project, items by type and direct link inserts. */
abstract class LinkTestSupport extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired LinkService links;

    long project;
    UserPrincipal admin;

    void setUpProject() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        project = projects.createProject("L" + UUID.randomUUID().toString().substring(0, 8), "연결", null);
    }

    long item(ItemType type) {
        return item(project, type);
    }

    long item(long projectId, ItemType type) {
        var r = items.apply(admin, projectId, new Batch(List.of(new NewItem(type, null, null, Map.of("name", "n"))), List.of(), List.of(),
                List.of(), List.of()));
        if (!r.rejected().isEmpty()) throw new IllegalStateException(r.rejected().toString());
        return r.createdIds().get(0);
    }

    /** Inserts a link without any rule checks. */
    long raw(LinkType t, long from, long to, String attrsJson) {
        return jdbc.sql("insert into link (project_id, link_type, from_id, to_id, attrs, created_by) values (?, ?, ?, ?, ?::jsonb, ?) returning id")
                .param(project).param(t.name()).param(from).param(to).param(attrsJson).param(admin.id()).query(Long.class).single();
    }

    long raw(LinkType t, long from, long to) {
        return raw(t, from, to, "{}");
    }

    void delete(long id) {
        items.apply(admin, project, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of()));
    }

    void restore(long id) {
        items.apply(admin, project, new Batch(List.of(), List.of(), List.of(), List.of(id), List.of()));
    }
}
