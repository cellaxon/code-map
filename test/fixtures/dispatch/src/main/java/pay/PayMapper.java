package pay;

import org.apache.ibatis.annotations.*;

@Mapper
public interface PayMapper {
    @Insert("insert into payment values (#{amount})")
    void insertPayment(PayForm form);

    @Insert("insert into mail values (#{amount})")
    void insertMail(PayForm form);

    @Insert("insert into sms values (#{amount})")
    void insertSms(PayForm form);

    @Insert("insert into refund values (#{amount})")
    void insertRefund(PayForm form);

    @Insert("insert into refund_log values (#{amount})")
    void insertRefundLog(PayForm form);

    @Select("select * from ledger where code = #{code}")
    String selectByCode(String code);

    @Select("select * from ledger where no = #{no}")
    String selectByNumber(Long no);
}
