# Backend / API

**Error this prevents:** a new endpoint skips input validation, skips authorization, or drifts from the spec contract.

- Every new endpoint validates input and returns a clear error (status + body).
- Check authorization on the server. Do not trust the client for permissions.
- Path, fields, and error codes match `specs-driven/specs/` or this change's delta.
- Do not log credentials, tokens, or sensitive payloads.
