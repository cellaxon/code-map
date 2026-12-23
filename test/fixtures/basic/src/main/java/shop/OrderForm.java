package shop;

public record OrderForm(String sku, int count) {
    public void validate() {
        if (count <= 0) throw new IllegalArgumentException("count");
    }
}
