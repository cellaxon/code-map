package app;

public enum Access {
    READ, WRITE;

    void check(Db db) {
        db.fromA();
    }
}
