# Project Context

> Автоматически обновляется workflow `.github/workflows/sync-context.yml` при каждом push в `main`.

## Структура файлов
```text
.agents/project.conf
.agents/rules/nextbus-architecture.md
.agents/skills/auto-task/SKILL.md
.agents/skills/dispatch/SKILL.md
.agents/skills/start-ticket/SKILL.md
.agents/workflows/auto-task.md
.github/ISSUE_TEMPLATE/agent-task.md
.github/workflows/sync-context.yml
.gitignore
AGENTS.md
CLAUDE.md
Dockerfile
GEMINI.md
HANDOFF.md
SPEC.md
android-twa/app/build.gradle
android-twa/app/src/main/AndroidManifest.xml
android-twa/app/src/main/java/app/nextbus/twa/Application.java
android-twa/app/src/main/java/app/nextbus/twa/DelegationService.java
android-twa/app/src/main/java/app/nextbus/twa/LauncherActivity.java
android-twa/app/src/main/res/drawable-anydpi/shortcut_legacy_background.xml
android-twa/app/src/main/res/drawable-hdpi/ic_notification_icon.png
android-twa/app/src/main/res/drawable-hdpi/splash.png
android-twa/app/src/main/res/drawable-mdpi/ic_notification_icon.png
android-twa/app/src/main/res/drawable-mdpi/splash.png
android-twa/app/src/main/res/drawable-xhdpi/ic_notification_icon.png
android-twa/app/src/main/res/drawable-xhdpi/splash.png
android-twa/app/src/main/res/drawable-xxhdpi/ic_notification_icon.png
android-twa/app/src/main/res/drawable-xxhdpi/splash.png
android-twa/app/src/main/res/drawable-xxxhdpi/ic_notification_icon.png
android-twa/app/src/main/res/drawable-xxxhdpi/splash.png
android-twa/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml
android-twa/app/src/main/res/mipmap-hdpi/ic_launcher.png
android-twa/app/src/main/res/mipmap-hdpi/ic_maskable.png
android-twa/app/src/main/res/mipmap-mdpi/ic_launcher.png
android-twa/app/src/main/res/mipmap-mdpi/ic_maskable.png
android-twa/app/src/main/res/mipmap-xhdpi/ic_launcher.png
android-twa/app/src/main/res/mipmap-xhdpi/ic_maskable.png
android-twa/app/src/main/res/mipmap-xxhdpi/ic_launcher.png
android-twa/app/src/main/res/mipmap-xxhdpi/ic_maskable.png
android-twa/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png
android-twa/app/src/main/res/mipmap-xxxhdpi/ic_maskable.png
android-twa/app/src/main/res/raw/web_app_manifest.json
android-twa/app/src/main/res/values/colors.xml
android-twa/app/src/main/res/values/strings.xml
android-twa/app/src/main/res/xml/filepaths.xml
android-twa/app/src/main/res/xml/shortcuts.xml
android-twa/build.gradle
android-twa/gradle.properties
android-twa/gradle/wrapper/gradle-wrapper.jar
android-twa/gradle/wrapper/gradle-wrapper.properties
android-twa/gradlew
android-twa/gradlew.bat
android-twa/manifest-checksum.txt
android-twa/settings.gradle
android-twa/store_icon.png
android-twa/twa-manifest.json
backend/data/gtfs-schedules.json.gz
backend/package-lock.json
backend/package.json
backend/src/__tests__/eta-correctness.test.ts
backend/src/__tests__/eta.service.test.ts
backend/src/__tests__/intent-router.service.test.ts
backend/src/__tests__/places.service.test.ts
backend/src/__tests__/schedule.service.test.ts
backend/src/__tests__/trip-planner.service.test.ts
backend/src/__tests__/user-context.service.test.ts
backend/src/config/env.ts
backend/src/index.ts
backend/src/mcp/server.ts
backend/src/services/bus-status.service.ts
backend/src/services/eta.service.ts
backend/src/services/geocoding.service.ts
backend/src/services/intent-router.service.ts
backend/src/services/places.service.ts
backend/src/services/redis.service.ts
backend/src/services/schedule.service.ts
backend/src/services/static-map.service.ts
backend/src/services/stride.service.ts
backend/src/services/supabase.service.ts
backend/src/services/trip-planner.service.ts
backend/src/services/user-context.service.ts
backend/src/types/bus.types.ts
backend/src/workers/polling.worker.ts
backend/tsconfig.json
database/import-full-gtfs.ts
database/import-gtfs-schedules.ts
database/migration_02_trip_search.sql
database/migration_03_intents_and_transfers.sql
database/migration_03_transfer_search.sql
database/migration_04_intercity_routes.sql
database/migration_04_user_history_and_local_stops.sql
database/migration_05_destination_resolution_and_strict_routing.sql
database/migration_05_line_940_and_highway_waypoints.sql
database/migration_06_full_country_south_eilat_beersheva.sql
database/migration_07_fast_nearby_lines.sql
database/migration_08_gtfs_schedules.sql
database/package-lock.json
database/package.json
database/schema.sql
database/seed-gtfs.ts
database/seed-line-940.ts
database/seed-local.ts
database/supabase_full_setup.sql
database/tsconfig.json
docs/PROJECT_CONTEXT.md
docs/PROJECT_INIT_TEMPLATE.md
docs/TASKS_HISTORY.md
docs/privacy.html
docs/spec.md
docs/terms.html
docs/walkthrough.md
frontend/angular.json
frontend/package-lock.json
frontend/package.json
frontend/proxy.conf.json
frontend/src/app/components/data-sources-footer/data-sources-footer.component.ts
frontend/src/app/components/interactive-map-view/interactive-map-view.component.ts
frontend/src/app/components/lite-timeline-view/lite-timeline-view.component.ts
frontend/src/app/components/next-bus-widget/next-bus-widget.component.ts
frontend/src/app/components/search-bar/search-bar.component.ts
frontend/src/app/models/bus.models.ts
frontend/src/app/services/voice-recognition.service.ts
frontend/src/assets/icon.svg
frontend/src/index.html
frontend/src/main.ts
frontend/src/styles.css
frontend/tsconfig.app.json
frontend/tsconfig.json
scripts/drive-relay.sh
scripts/play-console.mjs
store-assets/app-icon-512x512.png
store-assets/feature-graphic-1024x500.png
store-assets/nextbus_he.mp4
store-assets/nextbus_russian.mp4
store-assets/screenshots/01-home-local-lines.png
store-assets/screenshots/02-live-route-timeline.png
store-assets/screenshots/03-destination-trip-planner.png
store-assets/screenshots/04-interactive-map-view.png
twa-manifest.json
```

## Последние 15 коммитов
- `c518335` 2026-12-16 — chore(init): bootstrap Servel Standard constitution, queue bridge and context sync (Andrey Zavoznenko)
- `a351ea8` 2026-11-23 — chore(release): clean up codebase/UI markers and add gov.il sources & disclaimer for Play compliance (Andrey Zavoznenko)
- `d29721e` 2026-11-23 — chore(release): clean up codebase/UI markers and add gov.il sources & disclaimer for Play compliance (Andrey Zavoznenko)
- `4ad54e6` 2026-11-22 — chore(android): update TWA manifest, Gradle config, and icons for v1.1.0 (versionCode 2) (Andrey Zavoznenko)
- `272455a` 2026-11-22 — Fix hero route block layout for long multi-bus chains (Andrey Zavoznenko)
- `b511fdb` 2026-11-22 — feat(schedules,eta,stride): add GTFS stop_times schedules, real transfer waits, final walk ETA, and Stride upper time bound (Andrey Zavoznenko)
- `4f54e3a` 2026-11-22 — fix(routing,map,geocoding): fix POI anti-hijack, leg timeline slicing, duplicate pins, and nationwide PostgREST fallback (Andrey Zavoznenko)
- `b9c2028` 2026-11-21 — feat: complete multi-leg transfer visualizer, Rehovot Hollandit geocoding, and nationwide transit routing (Andrey Zavoznenko)
- `cc638ef` 2026-11-21 — feat: ingest full nationwide GTFS dataset and enable fast multi-transfer intercity routing (Andrey Zavoznenko)
- `722ac1c` 2026-11-21 — Remove PTT hero button, redesign hero & direction endpoints card, and add user location map zoom button (Andrey Zavoznenko)
- `6b21d97` 2026-11-21 — chore: update walkthrough for full GTFS coverage and route-pair caching (Andrey Zavoznenko)
- `44ea0ec` 2026-11-21 — feat(backend): add route-pair cache, fallback geocoding and city/GTFS schedule support (Andrey Zavoznenko)
- `0c43da9` 2026-11-21 — feat(db): add full Israel GTFS importer and city central-stop resolution (Andrey Zavoznenko)
- `b0f984b` 2026-11-21 — docs(spec): document full-country GTFS coverage, two-tier cache and fallback geocoding (Andrey Zavoznenko)
- `72f8d74` 2026-11-21 — Fix hero alignment, scrollable route/stop labels, Push-To-Talk UI & top-right recenter button (Andrey Zavoznenko)

## Актуальный `HANDOFF.md`
# nextBus — Session Handoff State
Compact disk sync between **Antigravity IDE** and **Claude Code**. Keep under 40 lines.

## Completed (`main`)
- Bootstrapped Servel Standard constitution, queue bridge, and context sync (GitHub: `andreizav/nextBus`, Google Drive: `projects/nextbus` / `1n-8LnCNit-dWpZFgmgONPFxNWFtiAbsv`).

## Verification
- Bridges checked (`gh auth status`, Google Drive folder `projects/nextbus` + `NEXT_TASK.md` verified), Zero-Seed `.gitignore` active.

## Next Atomic Step
- Run `next`, `/run-task`, or `/auto-task` to execute `T-001` or the first `ready` GitHub Issue.
