package shop;

import org.apache.ibatis.annotations.Mapper;

@Mapper
public interface OrderMapper {
    OrderView selectOrder(long id);

    void insertOrder(OrderForm form);

    void deleteExpired();

    int countWithoutStatement();
}
