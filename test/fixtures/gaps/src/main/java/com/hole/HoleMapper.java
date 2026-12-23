package com.hole;

import org.apache.ibatis.annotations.*;

@Mapper
public interface HoleMapper {
    @Select("select 1 from hole where id = #{id}")
    int selectHole(int id);

    @Insert("insert into hole_log values (#{message})")
    void info(String message);

    void missingStatement();
}
