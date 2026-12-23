package shop;

import org.apache.ibatis.annotations.Insert;

public interface AuditMapper {
    @Insert("insert into audit(action) values (#{action})")
    void log(String action);
}
