package req.spec;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

/** 개발 명세 over REST. Reading is open to everyone signed in, as every item read is. */
@RestController
public class DevSpecController {

    private final DevSpecService specs;

    public DevSpecController(DevSpecService specs) {
        this.specs = specs;
    }

    @GetMapping("/api/items/{id}/spec")
    DevSpec spec(@PathVariable long id) {
        return specs.spec(id);
    }
}
