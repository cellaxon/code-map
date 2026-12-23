package web;

import org.springframework.web.bind.annotation.RestController;

@RestController
public class ItemController implements ItemApi {
    private ItemMapper itemMapper;

    @Override
    public String getItem(long id) {
        return itemMapper.selectItem(id);
    }

    @Override
    public void deleteItem(long id) {
        itemMapper.deleteItem(id);
    }
}
