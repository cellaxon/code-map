package pay;

import org.springframework.stereotype.Service;

@Service
public class LedgerService {
    private PayMapper payMapper;

    public void read(String code) {
        payMapper.selectByCode(code);
    }

    public void read(Long no) {
        payMapper.selectByNumber(no);
    }
}
