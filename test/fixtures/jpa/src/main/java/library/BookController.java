package library;

import java.util.List;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.*;

@Controller
public class BookController {
    private final BookRepository books;
    private final AuthorRepository authors;

    public BookController(BookRepository books, AuthorRepository authors) {
        this.books = books;
        this.authors = authors;
    }

    @GetMapping("/books")
    public ResponseEntity<List<Book>> list(@RequestParam String title) {
        return ResponseEntity.ok(books.findByTitle(title));
    }

    @PostMapping("/books")
    public Book add(@RequestBody Book book) {
        return books.save(book);
    }

    @PutMapping("/books/{id}/archive")
    public void archive(@PathVariable Long id) {
        books.archive(id);
    }

    @DeleteMapping("/authors/{id}")
    public void removeAuthor(@PathVariable Long id) {
        authors.deleteById(id);
    }
}
