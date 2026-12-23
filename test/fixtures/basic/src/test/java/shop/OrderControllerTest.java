package shop;

import org.springframework.web.bind.annotation.*;

@RestController
class OrderControllerTest {
    @GetMapping("/only-in-tests")
    void ignored() {}
}
