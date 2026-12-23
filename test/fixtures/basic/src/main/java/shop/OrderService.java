package shop;

import org.springframework.stereotype.Service;

@Service
public class OrderService {
    private final OrderMapper orderMapper;
    private final AuditMapper auditMapper;
    private final StockClient stockClient;

    public OrderService(OrderMapper orderMapper, AuditMapper auditMapper, StockClient stockClient) {
        this.orderMapper = orderMapper;
        this.auditMapper = auditMapper;
        this.stockClient = stockClient;
    }

    public OrderView find(long id) {
        return orderMapper.selectOrder(id);
    }

    public void create(OrderForm form) {
        form.validate();
        orderMapper.insertOrder(form);
        auditMapper.log("create");
        stockClient.reserve(form.sku());
    }

    /** Not called from anywhere the analysis can see. */
    public void purge() {
        orderMapper.deleteExpired();
    }
}
