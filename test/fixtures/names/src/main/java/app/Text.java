package app;

/** Helpers that call each other and reach no data: they stay off the map. */
final class Text {
    static String join(String text, int times) {
        return times == 0 ? text : again(text, times);
    }

    private static String again(String text, int times) {
        return join(text + text, times - 1);
    }
}
