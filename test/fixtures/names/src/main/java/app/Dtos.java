package app;

public final class Dtos {
    public record Query(String text) {}

    public record Answer(String text) {}

    private Dtos() {}
}
