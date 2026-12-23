package pay;

import org.springframework.stereotype.Component;

@Component
public class MailNotifier implements Notifier {
    private PayMapper payMapper;

    @Override
    public void send(PayForm form) {
        payMapper.insertMail(form);
    }
}
