# Mobile

**Error this prevents:** business logic or secrets land in the UI, or the agent assumes a simulator runs inside the Linux container.

- New screens live in `<MODULE_PATH>`. Shared logic stays in its own module, not copied into each screen.
- Do not hard-code API keys, tokens, or production URLs in the client.
- Unit tests run without a simulator. iOS Simulator and signing run on a macOS host. Prefer the host for the Android emulator (KVM if you run it on Linux).
- Network fields match the API spec. Do not invent client-only fields.
