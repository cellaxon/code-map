package app.b;

import app.Db;

public class Store {
    private Db db;

    public void load() {
        db.fromB();
    }
}
