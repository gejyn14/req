package req.screen;

import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import req.auth.UserPrincipal;
import req.screen.ScreenPinService.CommentPin;
import req.screen.ScreenPinService.Pin;
import req.screen.ScreenPinService.Spot;

@RestController
public class ScreenPinController {

    public record NewComment(Spot spot, String body) {}

    private final ScreenPinService pins;

    ScreenPinController(ScreenPinService pins) {
        this.pins = pins;
    }

    @GetMapping("/api/items/{id}/screen-pins")
    List<Pin> list(@PathVariable long id) {
        return pins.pins(id);
    }

    /** Places the requirement on the screen, or moves it there. */
    @PutMapping("/api/items/{id}/screen-pins/items/{itemId}")
    Pin place(UserPrincipal u, @PathVariable long id, @PathVariable long itemId, @RequestBody Spot spot) {
        return pins.placeItem(u, id, itemId, spot);
    }

    @PostMapping("/api/items/{id}/screen-pins/comments")
    CommentPin comment(UserPrincipal u, @PathVariable long id, @RequestBody NewComment body) {
        return pins.comment(u, id, body.spot(), body.body());
    }

    @PutMapping("/api/screen-pins/{pin}")
    Pin move(UserPrincipal u, @PathVariable long pin, @RequestBody Spot spot) {
        return pins.move(u, pin, spot);
    }

    @DeleteMapping("/api/screen-pins/{pin}")
    Map<String, Boolean> remove(UserPrincipal u, @PathVariable long pin) {
        pins.remove(u, pin);
        return Map.of("ok", true);
    }
}
