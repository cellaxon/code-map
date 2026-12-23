package app;

import app.a.*;
import app.b.*;
import org.springframework.web.bind.annotation.*;

/** Does not compile as written; the analysis must say that it cannot tell the two classes apart. */
@RestController
public class WildcardController {
    private Store store;

    @GetMapping("/wildcard")
    public void byWildcard() {
        store.load();
    }
}
