package pay;

import java.util.List;
import org.springframework.web.bind.annotation.*;

@RestController
public class PayController {
    private final PayService payService;
    private final Notifier notifier;
    private final LedgerService ledger;
    private final RefundService refunds;

    PayController(PayService payService, Notifier notifier, LedgerService ledger, RefundService refunds) {
        this.payService = payService;
        this.notifier = notifier;
        this.ledger = ledger;
        this.refunds = refunds;
    }

    /** One implementation. */
    @PostMapping("/pay")
    public void pay(@RequestBody PayForm form) {
        payService.pay(form);
    }

    /** Two implementations. */
    @PostMapping("/notify")
    public void notifyAll(@RequestBody PayForm form) {
        notifier.send(form);
    }

    /** Overloads with the same number of arguments: by code, by number. */
    @GetMapping("/ledger/{code}")
    public void byCode(@PathVariable String code) {
        ledger.read(code);
    }

    @GetMapping("/ledger/no/{no}")
    public void byNumber(@PathVariable Long no) {
        ledger.read(no);
    }

    /** The argument type is unknown, so either overload is possible. */
    @GetMapping("/ledger/raw")
    public void byRaw() {
        ledger.read(External.value());
    }

    /** Method reference and lambda. */
    @PostMapping("/refunds")
    public void refund(@RequestBody List<PayForm> forms) {
        forms.forEach(refunds::refund);
    }

    @PostMapping("/refunds/lambda")
    public void refundLambda(@RequestBody List<RefundService> services, @RequestBody PayForm form) {
        services.forEach(s -> s.refund(form));
    }

    /** super call: the parent's method, not the override. */
    @PostMapping("/refunds/partial")
    public void partial(@RequestBody PayForm form) {
        refunds.partial(form);
    }
}
