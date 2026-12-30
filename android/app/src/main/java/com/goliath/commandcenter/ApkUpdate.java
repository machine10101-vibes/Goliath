package com.goliath.commandcenter;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import java.io.File;
import java.util.Arrays;

final class ApkUpdate {
    private ApkUpdate() {}

    // The Android installer performs the final signature verification.
    static long verifiedVersion(Context app, File file) {
        if (!file.isFile()) return 0;
        try {
            PackageManager pm = app.getPackageManager();
            int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo installed = pm.getPackageInfo(app.getPackageName(), flags);
            PackageInfo apk = pm.getPackageArchiveInfo(file.getAbsolutePath(), flags);
            if (apk == null || !app.getPackageName().equals(apk.packageName)) return 0;
            if (Build.VERSION.SDK_INT >= 28) {
                if (apk.signingInfo == null || installed.signingInfo == null
                        || installed.signingInfo.getApkContentsSigners().length == 0
                        || !Arrays.equals(installed.signingInfo.getApkContentsSigners(), apk.signingInfo.getApkContentsSigners())) return 0;
                return apk.getLongVersionCode();
            }
            if (installed.signatures == null || installed.signatures.length == 0
                    || !Arrays.equals(installed.signatures, apk.signatures)) return 0;
            return apk.versionCode;
        } catch (PackageManager.NameNotFoundException | RuntimeException ignored) {
            return 0;
        }
    }
}
