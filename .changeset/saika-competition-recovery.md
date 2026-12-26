---
"@sasakiuri/saika-lane": patch
"@sasakiuri/saika-director": patch
"@sasakiuri/saika-vista": patch
"@sasakiuri/saika-docs": patch
---

- Lane advances past completed series before starting the next one and keeps progress and clocks aligned with the active series. Reconnection preserves pending shots and assignments across interrupted retries.
- Director publishes the validated final scores, checks the event's hit threshold and keeps ranking evidence aligned with recorded shots. Publication checks include competitions linked through individual Final results.
- Vista follows the visible page, detects conflicting display settings and requires fresh confirmations after clock changes.
- Docs adds Vista to the main guides, improves search for technical terms next to Japanese text and supports retrying an invalid search index.
