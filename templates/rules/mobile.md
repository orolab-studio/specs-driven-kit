# Mobile

**Lỗi cần chặn:** nhét business logic và secret vào UI, hoặc giả định simulator chạy trong container Linux.

- Screen mới nằm trong `<MODULE_PATH>`. Logic dùng lại để ở module riêng, không copy vào từng screen.
- Không hard-code API key, token, hoặc URL production trong client.
- Unit test chạy được không cần simulator. iOS Simulator và signing chạy trên host macOS. Android emulator ưu tiên host (cần KVM nếu chạy trong Linux).
- Contract mạng khớp spec API. Không bịa field chỉ có trên client.
