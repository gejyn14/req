package req.mention;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

/** 연결's mentions over REST. Reading is open to everyone signed in, as links are. */
@RestController
class MentionController {

    private final MentionIndex index;

    MentionController(MentionIndex index) {
        this.index = index;
    }

    @GetMapping("/api/items/{id}/mentions")
    MentionIndex.View of(@PathVariable long id) {
        return index.of(id);
    }
}
