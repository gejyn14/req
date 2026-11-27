package req.auth;

import java.time.Instant;
import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** User names for every signed-in role: the grid's 담당자 cells, and later the @-mention picker. */
@RestController
public class UserLookupController {

    static final int SEARCH_LIMIT = 20;

    private final UserRepository users;

    public UserLookupController(UserRepository users) {
        this.users = users;
    }

    /**
     * Without {@code q}: every user, inactive ones too. With it: up to 20 active users matching login or name; with
     * {@code item} too, who wrote on the item first, then the people of its 업무 (the @ picker of a comment on it). With
     * {@code ask}: only those a 확인요청 may ask (its dialog's picker), so not a 조회 user.
     */
    @GetMapping("/api/users")
    List<UserRepository.UserRef> users(@RequestParam(required = false) String q, @RequestParam(required = false) Long item,
            @RequestParam(defaultValue = "false") boolean ask) {
        if (q == null || q.isBlank()) return users.refs();
        return users.searchActive(q.trim(), item, ask, SEARCH_LIMIT);
    }

    /**
     * Each person's name at {@code at} where it is on record: the last rename by then, or today's name for one never
     * renamed. One renamed only since is left out: the name then is not kept, so a chip shows its own label.
     */
    @GetMapping("/api/users/names")
    List<UserRepository.NameThen> names(@RequestParam Instant at) {
        return users.namesAt(at);
    }
}
