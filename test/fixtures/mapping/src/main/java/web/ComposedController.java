package web;

@ApiController
public class ComposedController {
    private ItemMapper itemMapper;

    @JsonGet("/composed/{id}")
    public String composed(long id) {
        return itemMapper.selectItem(id);
    }
}
