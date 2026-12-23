package web;

import static org.springframework.web.bind.annotation.RequestMethod.*;

import org.springframework.web.bind.annotation.*;

@RestController
public class MultiController {
    static final String PREFIX = "/const";
    private ItemMapper itemMapper;

    @GetMapping({"/a", "/b"})
    public String paths(long id) {
        return itemMapper.selectItem(id);
    }

    @RequestMapping(path = "/both", method = {GET, POST})
    public String methods(long id) {
        return itemMapper.selectItem(id);
    }

    @RequestMapping("/any")
    public String any(long id) {
        return itemMapper.selectItem(id);
    }

    @GetMapping(PREFIX + "/{id}")
    public String constant(long id) {
        return itemMapper.selectItem(id);
    }
}
