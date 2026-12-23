package pay;

import org.springframework.stereotype.Service;

@Service
public class PayServiceImpl implements PayService {
    private final PayMapper payMapper;

    PayServiceImpl(PayMapper payMapper) {
        this.payMapper = payMapper;
    }

    @Override
    public void pay(PayForm form) {
        payMapper.insertPayment(form);
    }
}
