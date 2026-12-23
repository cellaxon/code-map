package pay;

import org.springframework.stereotype.Service;

@Service
public class RefundService extends BaseRefundService {
    @Override
    public void refund(PayForm form) {
        payMapper.insertRefundLog(form);
    }

    public void partial(PayForm form) {
        super.refund(form);
    }
}
