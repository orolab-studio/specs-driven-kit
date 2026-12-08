---
name: add-mobile-screen
description: Add one mobile screen (iOS, Android, or cross-platform) and a test that does not need a simulator. Use when the user asks for an app screen. Do not use for a server endpoint or a migration.
---
<!-- specs-driven-kit:managed -->

# add-mobile-screen

1. Put the screen in `<MOBILE_ROOT>`. Shared logic does not live inside the widget or view.
2. Do not put API keys, tokens, or production URLs in the client.
3. Follow `skills/test-writer/SKILL.md` for one unit test of state or the presenter. That test must not need a simulator.
4. iOS Simulator and signing run on a macOS host. Prefer the host for the Android emulator. The Linux sandbox is not where the simulator runs.

Examples, only if the repo already uses that stack:

- Flutter: widget in `lib/screens/`, `flutter test`.
- React Native: screen in `apps/mobile/src/screens/`, `npm test`.
- iOS SwiftUI or Android Compose: screen in the app module, unit tests on the host, not in the container.
