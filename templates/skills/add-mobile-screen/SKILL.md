---
name: add-mobile-screen
description: Thêm một screen mobile (iOS, Android, hoặc cross-platform) và test không cần simulator. Dùng khi người dùng xin màn hình app. Không dùng cho endpoint server hay migration.
---
<!-- specs-driven-kit:managed -->

# add-mobile-screen

1. Đặt screen trong `<MOBILE_ROOT>`. Logic dùng lại không nằm trong widget hoặc view.
2. Không ghi API key, token, hoặc URL production vào client.
3. Thêm unit test cho state hoặc presenter. Không bắt simulator cho test đó.
4. iOS Simulator và signing chạy trên macOS host. Android emulator ưu tiên host. Container Linux của sandbox không phải nơi chạy simulator.

Ví dụ, chỉ khi repo đã theo stack đó:

- Flutter: widget trong `lib/screens/`, `flutter test`.
- React Native: screen trong `apps/mobile/src/screens/`, `npm test`.
- iOS SwiftUI hoặc Android Compose: screen trong module app, unit test host, không giả lập trong container.
