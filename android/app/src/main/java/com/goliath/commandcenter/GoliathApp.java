package com.goliath.commandcenter;

import android.app.Application;

public final class GoliathApp extends Application {
    private Engine engine;

    Engine engine() {
        if (engine == null) engine = new Engine(this);
        return engine;
    }
}
