package pay;

import org.springframework.stereotype.Component;

@Component
public class SmsNotifier implements Notifier {
    private PayMapper payMapper;

    @Override
    public void send(PayForm form) {
        payMapper.insertSms(form);
    }
}
