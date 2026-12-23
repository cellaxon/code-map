package app.a;

import app.Db;

public class Store {
    private Db db;

    public void load() {
        db.fromA();
    }
}
