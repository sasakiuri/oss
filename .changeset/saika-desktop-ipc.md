---
"@sasakiuri/saika-ipc": minor
"@sasakiuri/saika-platform": minor
---

Move `publication-window` from `@sasakiuri/saika-ipc` to `@sasakiuri/saika-platform`. Platform also provides file replacement, crash recording, serial queues and window protection. For routers that forward the original response after validation, `InferHandlers<C, 'received'>` requires response data to satisfy both the input and output types of the response schema.
