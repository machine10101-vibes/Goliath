package com.goliath.commandcenter;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

/** Check even when the dashboard is closed. Android owns the actual download. */
public final class UpdateJob extends JobService {
    private static final int ID = 301;
    private JobParameters running;

    static void schedule(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        try {
            if (jobs == null || jobs.getPendingJob(ID) != null) return;
            jobs.schedule(new JobInfo.Builder(ID, new ComponentName(context, UpdateJob.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_NOT_ROAMING)
                    .setPeriodic(6L * 60 * 60 * 1000)
                    .setPersisted(true)
                    .build());
        } catch (IllegalStateException | SecurityException ignored) {
            // Foreground checks still work when the system restricts background jobs.
        }
    }

    static void cancel(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs != null) jobs.cancel(ID);
    }

    @Override public boolean onStartJob(JobParameters params) {
        Engine engine = ((GoliathApp) getApplication()).engine();
        if (!engine.updatesAllowed()) return false;
        running = params;
        engine.checkApk(false, () -> {
            if (running == params) {
                running = null;
                jobFinished(params, false);
            }
        });
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        running = null;
        return true;
    }
}
