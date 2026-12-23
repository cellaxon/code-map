package com.hole;

import org.springframework.stereotype.Service;

@Service
public class Deep {
    private HoleMapper holeMapper;

    public void one() { two(); }

    private void two() { three(); }

    private void three() { four(); }

    private void four() { holeMapper.selectHole(1); }

    public String describe() { return "deep"; }
}
