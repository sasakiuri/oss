---
"@sasakiuri/saika-ipc": minor
"@sasakiuri/saika-platform": minor
---

Move `publication-window` from `@sasakiuri/saika-ipc` to `@sasakiuri/saika-platform`. Platform also provides file replacement, crash recording, serial queues and window protection. IPC handlers can select the received input type with `InferHandlers<C, 'received'>` when forwarding values before parsing.
