package web;

import org.apache.ibatis.annotations.*;

@Mapper
public interface ItemMapper {
    @Select("select name from item where id = #{id}")
    String selectItem(long id);

    @Delete("delete from item where id = #{id}")
    void deleteItem(long id);
}
