# Building the Android and iOS apps

The mobile apps are the same web client (`client/`) packaged with [Capacitor](https://capacitorjs.com).
WebRTC runs in the system WebView: Android System WebView, or WKWebView on iOS 14.3+.

## One-time setup

```bash
cd client
npm install
npm run build
npx cap add android      # creates client/android (needs nothing but Node)
npx cap add ios          # creates client/ios (macOS + Xcode + CocoaPods)
```

## Android

Requirements: Android Studio (it bundles the SDK and JDK).

1. **Permissions**: add these to `client/android/app/src/main/AndroidManifest.xml`, inside `<manifest>`:
   ```xml
   <uses-permission android:name="android.permission.INTERNET" />
   <uses-permission android:name="android.permission.RECORD_AUDIO" />
   <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
   <uses-permission android:name="android.permission.CAMERA" />
   <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
   <uses-permission android:name="android.permission.WAKE_LOCK" />
   ```
   Capacitor's WebView forwards `getUserMedia` to the runtime permission prompt.
2. **Push (FCM)**:
   - Create a Firebase project and add an Android app with package `com.zelvo.app`.
   - Download `google-services.json` into `client/android/app/`.
   - In Firebase → Project settings → Service accounts → *Generate new private key*, save the JSON to
     `server/secrets/fcm-service-account.json`, and set
     `FCM_SERVICE_ACCOUNT_FILE=/secrets/fcm-service-account.json` in `server/.env`.
3. Build and run with `npm run android` (it builds, syncs, and opens Android Studio), then Run ▶.
   For a store build: Build → Generate Signed App Bundle.

## iOS

Requirements: a Mac with Xcode 15+ and an Apple Developer account.

1. Add to `client/ios/App/App/Info.plist`:
   ```xml
   <key>NSMicrophoneUsageDescription</key><string>Zelvo needs the microphone for calls.</string>
   <key>NSCameraUsageDescription</key><string>Zelvo needs the camera for video calls.</string>
   <key>UIBackgroundModes</key><array><string>audio</string><string>remote-notification</string><string>voip</string></array>
   ```
2. In Xcode → Signing & Capabilities, add **Push Notifications** and **Background Modes**
   (Audio, Remote notifications, Voice over IP).
3. **Push (APNs)**: in Apple Developer → Keys, create a key with APNs enabled. Download the
   `AuthKey_XXXX.p8` file into `server/secrets/`, then set `APNS_KEY_FILE`, `APNS_KEY_ID`,
   `APNS_TEAM_ID` and `APNS_BUNDLE_ID=com.zelvo.app` in `server/.env`. Set `APNS_PRODUCTION=true`
   for TestFlight and App Store builds.
4. Build and run with `npm run ios`, then Run ▶ on a real device. The simulator has no push.

## How background calls work in v1

1. Someone calls you, but your app is closed, so you have no live registration.
2. Asterisk asks the API to push. FCM, APNs or Web Push shows an "Incoming Zelvo call" notification.
3. You tap it, the app opens and registers, and Asterisk (waiting up to 20 s) rings you. You answer.

## Phase 2: native call experience (recommended before store launch)

For "rings like a normal phone call on the lock screen" behaviour:

- **iOS**: PushKit VoIP push + CallKit. Apple requires every VoIP push to report a CallKit call.
  Implement this as a small Capacitor plugin (Swift), and switch the API's APNs sender to
  `apns-push-type: voip` with topic `com.zelvo.app.voip`.
- **Android**: a high-priority data FCM message that starts a `ConnectionService` / full-screen
  intent notification (Kotlin plugin), plus a foreground service of type `phoneCall` during calls.

The SIP/WebRTC engine stays the same. Only the wake-up and ringing UI move to native code.
