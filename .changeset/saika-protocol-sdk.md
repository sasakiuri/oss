---
"@sasakiuri/saika-protocol": minor
---

Move `v3/node-tls-identity` to `v3-node/tls-identity`. Add `v3-node/node-credentials`, `v3-node/wire-digest`, `canonicalWireValue`, Lane query schemas and `WireRecords`. The `get-competition-state` query result now requires `effectiveMode` (`SIGHTING` or `MATCH`). Operation support now uses `IMPLEMENTED` or `NOT_IMPLEMENTED` with an optional note. Describe `If-Saika-Profile`, recording clock, roster ruling and retransmission request reads and sealed collection state in the API specification.
