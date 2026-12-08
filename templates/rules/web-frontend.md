# Web frontend

**Error this prevents:** the agent adds a component or state pattern the module already has, or drops the a11y the screen already uses.

- Read the existing UI in `<MODULE_PATH>` before adding a component.
- Reuse the current components, tokens, and state. Do not add a UI library in one change unless the design says so.
- Keep accessible names, focus, and text with the visual change.
- Do not call production APIs or embed secrets in the frontend bundle.
