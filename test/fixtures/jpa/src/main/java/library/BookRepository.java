package library;

import java.util.List;
import org.springframework.data.jpa.repository.*;

public interface BookRepository extends JpaRepository<Book, Long> {
    List<Book> findByTitle(String title);

    @Modifying
    @Query("update Book b set b.archived = true where b.id = :id")
    void archive(Long id);
}
