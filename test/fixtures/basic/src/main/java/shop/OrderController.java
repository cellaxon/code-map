package shop;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/orders")
public class OrderController {
    private final OrderService orderService;

    public OrderController(OrderService orderService) {
        this.orderService = orderService;
    }

    @GetMapping("/{id}")
    public OrderView find(@PathVariable long id) {
        return orderService.find(id);
    }

    @PostMapping
    public void create(@RequestBody OrderForm form) {
        orderService.create(form);
    }

    @GetMapping("/health")
    public String health() {
        return "ok";
    }
}
