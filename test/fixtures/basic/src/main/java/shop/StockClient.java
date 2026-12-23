package shop;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class StockClient {
    private final JdbcTemplate jdbc;

    public StockClient(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void reserve(String sku) {
        jdbc.queryForObject("select count(*) from stock where sku = ?", Integer.class, sku);
        jdbc.update("update stock set reserved = reserved + 1 where sku = ?", sku);
    }
}
