/**
 * Where to get the Android app (the header strip and /android). It is public on Google Play; the iPhone app is still
 * coming soon.
 */

/** The Play package; it can never change after the first release (android/app/build.gradle.kts applicationId). */
export const ANDROID_PACKAGE = "app.fiftybar";
/** The store page. */
export const PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;
/** Bugs, odd forecasts and ideas. */
export const SUPPORT_EMAIL = "support@50bar.app";
