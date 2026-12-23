package pay;

public abstract class BaseRefundService {
    protected PayMapper payMapper;

    public void refund(PayForm form) {
        payMapper.insertRefund(form);
    }
}
