---
name: add-api-endpoint
description: Add one HTTP endpoint (route, input validation, error status, contract test). Use when the user asks for an API or a new route. Do not use for a DB migration, web UI, or mobile screen.
---
<!-- specs-driven-kit:managed -->

# add-api-endpoint

1. Put the contract in a `REQ-` delta before code when the change touches several files.
2. Add the route under `<API_ROOT>`. Validate input. Return a clear error for bad input or missing permission.
3. Do not log a body that contains a secret.
4. Add a test that calls the route (status and main fields).

Examples, only if the repo already uses that stack:

- Node: handler in `apps/api`, test with `node --test` or `npm test`.
- Go: `http.Handler` in `apps/api`, `go test ./apps/api/`.
