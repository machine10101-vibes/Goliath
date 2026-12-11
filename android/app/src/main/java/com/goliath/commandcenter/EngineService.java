package com.goliath.commandcenter;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import androidx.core.app.NotificationCompat;

public final class EngineService extends Service implements Engine.Listener {
    static final String ACTION_STOP = "com.goliath.commandcenter.STOP";
    private static final String CHANNEL = "engine";
    private static final int NOTE = 1;
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationChannel channel = new NotificationChannel(CHANNEL, "On-device model", NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        startInForeground("Goliath is running the on-device model.");
        ((GoliathApp) getApplication()).engine().addListener(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            ((GoliathApp) getApplication()).engine().stop();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        startInForeground(((GoliathApp) getApplication()).engine().statusText());
        return START_STICKY;
    }

    @Override
    public void onChanged() {
        String text = ((GoliathApp) getApplication()).engine().statusText();
        main.post(() -> startInForeground(text));
    }

    @Override
    public void onDestroy() {
        ((GoliathApp) getApplication()).engine().removeListener(this);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startInForeground(String text) {
        Intent stop = new Intent(this, EngineService.class).setAction(ACTION_STOP);
        PendingIntent pending = PendingIntent.getService(this, 2, stop, PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Goliath")
                .setContentText(text)
                .setOngoing(true)
                .addAction(R.drawable.ic_stat, "Stop", pending)
                .build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTE, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTE, notification);
        }
    }
}
