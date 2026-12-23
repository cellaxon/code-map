package app;

import static app.Dtos.*;

import org.springframework.web.bind.annotation.*;

@RestController
public class NestedController {
    private Db db;

    /** Nested types through a static import, and a method of an enum constant. */
    @PostMapping("/nested")
    public Answer nested(@RequestBody Query query) {
        Access.READ.check(db);
        return new Answer(Text.join(query.text(), 3));
    }
}
