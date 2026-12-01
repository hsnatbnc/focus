# Focus

A calm Pomodoro timer that helps you get deep work done.

**Live app:** https://hsnatbnc.github.io/focus/

![screenshot](screenshot.png)

## Features

- **Three modes:** Focus (25 min), Short break (5 min) and Long break (15 min). A long break comes after every 4 focus sessions. You can change every duration in Settings.
- **A big dial timer** with start, pause, reset and skip. The timer counts down from a stored end time, so it stays accurate when the tab is in the background or the phone is locked. Close the app mid-session, reopen it later, and it picks up where it should be.
- **Auto-start** the next phase if you like. The browser tab title shows the time remaining.
- **End-of-phase alerts:** a soft chime made with the Web Audio API (no sound files), vibration on supported phones, and an optional system notification. Focus asks for notification permission only when you turn notifications on.
- **Current focus:** note what you're working on, and keep a short task list for today with checkboxes. Tap the target icon on a task to make it your current focus. Unfinished tasks carry over to the next day.
- **Stats:** focus minutes and sessions for today, a bar chart of the last 7 days, and your all-time total.
- **Keyboard shortcuts** on desktop: `Space` starts or pauses, `R` resets, `S` skips.
- **Keep screen on:** an optional Screen Wake Lock while the timer runs.
- Each mode has its own color: tomato red for focus, teal for short breaks, deep blue for long breaks. Light and dark themes follow your system.
- Installable and works fully offline.

## Install on your phone

- **iOS (Safari):** open the link, tap **Share**, then **Add to Home Screen**.
- **Android (Chrome):** open the link, tap the **⋮ menu**, then **Install app** (or **Add to Home screen**).

## Privacy

No accounts, no tracking, data stays on your device. Settings, tasks and stats are saved in your browser's `localStorage` and never leave your device.

## Run locally

```sh
python3 -m http.server
```

Then open http://localhost:8000/.

## Tech notes

- Plain HTML, CSS and vanilla JavaScript. No frameworks, no build step, no external requests.
- `sw.js` precaches the app shell and serves it cache-first, so the app works offline after the first visit.
- The running timer stores an absolute end timestamp. Remaining time is always `endAt - now`, so it doesn't drift when the browser throttles background timers. On reopen, any phases that finished while the app was closed are counted, and auto-started phases are chained from the exact end times.
- When the service worker is available, notifications are shown with `ServiceWorkerRegistration.showNotification`. Tapping one brings the app back into focus.
- All paths are relative, so the app runs from any sub-path (such as GitHub Pages).

## License

MIT. See [LICENSE](LICENSE).
