package app;

import org.apache.ibatis.annotations.*;

@Mapper
public interface Db {
    @Select("select 1 from a")
    int fromA();

    @Select("select 1 from b")
    int fromB();
}
