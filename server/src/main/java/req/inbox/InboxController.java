package req.inbox;

import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;

/** The signed-in user's bell: notifications and to-do lists. Every call reads or marks only the caller's own. */
@RestController
public class InboxController {

    private final Inbox inbox;
    private final TodoService todos;

    public InboxController(Inbox inbox, TodoService todos) {
        this.inbox = inbox;
        this.todos = todos;
    }

    @GetMapping("/api/projects/{p}/notifications")
    InboxPage page(UserPrincipal u, @PathVariable long p, @RequestParam(required = false) String before) {
        return inbox.page(u, p, before);
    }

    @GetMapping("/api/projects/{p}/notifications/unread")
    Map<String, Integer> unread(UserPrincipal u, @PathVariable long p) {
        return Map.of("unread", inbox.unread(u, p));
    }

    @GetMapping("/api/notifications/{id}/links")
    LinkedNote links(UserPrincipal u, @PathVariable long id) {
        return inbox.links(u, id);
    }

    @PostMapping("/api/notifications/{id}/read")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void read(UserPrincipal u, @PathVariable long id) {
        inbox.read(u, id);
    }

    @PostMapping("/api/projects/{p}/notifications/read-all")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void readAll(UserPrincipal u, @PathVariable long p) {
        inbox.readAll(u, p);
    }

    @GetMapping("/api/projects/{p}/todo")
    Todo todo(UserPrincipal u, @PathVariable long p) {
        return todos.todo(u, p);
    }
}
