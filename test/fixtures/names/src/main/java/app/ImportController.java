package app;

import app.b.Store;
import org.springframework.web.bind.annotation.*;

@RestController
public class ImportController {
    private Store store;

    @GetMapping("/import")
    public void byImport() {
        store.load();
    }
}
