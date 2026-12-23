package web;

import org.springframework.web.bind.annotation.*;

/** Mapping annotations live on the interface, as OpenAPI Generator writes them. */
@RequestMapping("/items")
public interface ItemApi {
    @GetMapping("/{id}")
    String getItem(@PathVariable long id);

    @RequestMapping(value = "/{id}", method = RequestMethod.DELETE)
    void deleteItem(@PathVariable long id);
}
