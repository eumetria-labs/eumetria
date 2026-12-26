# Changelog

What changed in each release of Eumetria. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/): a major version for a change that
needs you to do something when you update (a setting, nginx, a manual step),
a minor version for new features, a patch for fixes.

The section of a release becomes its notes on GitHub; see
[Updates and releases](https://eumetria-labs.github.io/eumetria/operations/updates/).

## [Unreleased]

### Added

- **Maintain** phases have a weight range to stay in: a target weight (your Yazio goal by default) and ±1 kg either side, both adjustable in the phase. The weight tile then reads "In range · 73–75 kg" or "0.4 kg above range", judged on the 7-day average, instead of the kilos to your goal; the weight chart, share card and report shade the range, and the weekly review, the coach and the export know it.
- The **Today card** steps back through the days (‹ ›, or a calendar to pick one) and shows the picked day as it was: calories, macros against that day's goals, steps, scores, check-in, phase and the records of that week. **Today** brings it back.
- A **full refresh every night**, at 01:00 by default, so edits to older days in Yazio come in by themselves. On, off and the time under **Settings → Sync**.
- Benchmark workouts: **Weighted vest** on a result, in kg or lb. Results in a vest have their own best next to the one without (Murph with a vest, Murph without), shown both in the workout's window and as two lines in its chart; the list keeps one row per workout. Among results in a vest a heavier vest wins, then the score. The weekly review, the coach and the export know the vest.
- Benchmark workouts: optional **Time** on **Max reps** and **AMRAP** results, for workouts whose duration changes as you scale up (such as a single Murph Prep benchmark). At the same score, a shorter time wins; timed **Max reps** results also track pace (**reps/min**) in the list, as a **Best pace** tile and **Reps / Pace** chart switch in the workout's window, in the export (`duration_s`, `reps_per_min`), and for the coach and weekly review.
- **Notifications** on your devices (Web Push): the security alerts that go by mail, also as a notification on your phone or computer, with or without e-mail. Turn them on per browser under **Settings → Devices & API tokens**, with a test button; they end with the session that turned them on. Admins can also get one per new version (**Settings → Update**).
- Profile → Account: **Height**, which the coach gets with your sex and age, and **Box or gym**, shown at the bottom of a benchmark workout's picture.
- Insights → Streaks: for food logged and each goal, the days in a row it was met, the longest streak so far, and when it was last missed — for alcohol, the last drink, how many days ago and its grams. Below them, the last training (with the days trained in the last 4 weeks) and the last weigh-in. Over everything synced, not just the range.

### Changed

- The Instagram handle is gone from the profile: nothing used it. A handle already saved is deleted with the update.
- How a benchmark workout is scored now reads "For time", "AMRAP", "Max reps" and "Max weight", with a line under the choice on what each is for. The stored values are the same.
- The weekly review and the coach name check-in answers by the words you picked ("energy low", "Muskelkater leicht"), not as a number from 1 to 5. Reviews already written keep their wording until rewritten.

### Fixed

- Cancelling the file picker of **Add image** no longer closes the window it was opened from: the Training form (and what was typed in it) stays open.
- A lift's **History** now lists every training with that lift, not only saved results: its top work set with all its sets, and a ✎ that opens the training. Best, PB and the progress chart still count only bests. The separate "Last sessions" list is gone, the history has it.
- The result forms no longer show an empty "Fitbit workout" checkbox on a day without a workout.

## [1.0.1] - 2026-11-27

### Fixed

- Settings → Update: the Install / Switch button was hidden. Automatic installs weren't affected.

## [1.0.0] - 2026-11-27

The first release. Everything Eumetria does so far, in one container:

### Data

- Yazio sync: meals, calories, macros, micronutrients and alcohol, with meal photos and recipes.
- Fitbit and Pixel Watch through Google Health: sleep, heart rate, steps, workouts with routes and heart-rate zones, VO2 max.
- One SQLite database for everything (`app.db`); older `history.json` files are imported on the first start.

### Dashboard

- Today, Nutrition, Body & Sleep, Training and Insights, on a wide screen and as an installable phone app with a bottom tab bar, shortcuts and a share target.
- Eumetria's own Sleep, Recovery and Readiness scores; sleep timing (regularity, chronotype, social jetlag).
- Morning check-in with day tags, phases and events, goal hit rates and a correlation explorer.
- Year in review with a picture to share: in December for the running year, in January for the last one.
- Search, export (CSV/JSON), a printable report and share pictures.

### Training

- A Training is the container for a workout: its device workouts, sets, lifts, benchmark results and the note, logged with one form.
- Personal bests for lifts and benchmark workouts, e1RM and strength over time, a training calendar.
- "Not logged yet": workouts without a training, by the workout types you choose (Profile → Training). The same types decide the days trained in the calendar, the report and the year in review.
- Whiteboard photos in notes, transcribed by Claude when wanted.

### Claude

- Weekly review and an in-dashboard coach chat, through the Anthropic API or an optional Claude Code runner on your own subscription.
- An MCP server (`/api/mcp`, read-only) for asking Claude Code about your data.

### Accounts and security

- Accounts with roles and scopes, passkeys, security keys and authenticator apps, recovery codes, device cookies.
- Profile and Settings views; secrets encrypted with `SETTINGS_KEY`.
- Nightly backups, encrypted with a passphrase and optionally copied to Google Drive.

### Releases

- Versioned images: `:1.0.0`, `:1.0` and `:1` for releases, `:latest` for the newest commit on main. The footer shows the version the server runs to anyone signed in, linked to its release notes; `-version` prints it.
- In-place updates from **Settings → Update**: two channels, stable (`:1`) and edge (`:latest`), a dot and an "Update available" chip for admins, an optional e-mail, and what's new before you install.
- An optional updater container (`eumetria-updater`) installs an update with one click: a backup first, then the new images, a health check, and the old version back if the new one doesn't come up. Stable updates and security rebuilds install by themselves at 04:00 unless switched off. It replaces the nightly cron (`deploy/cron` is gone).
- A new major version is a notice with its steps, never installed on its own.

[Unreleased]: https://github.com/eumetria-labs/eumetria/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/eumetria-labs/eumetria/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/eumetria-labs/eumetria/releases/tag/v1.0.0
