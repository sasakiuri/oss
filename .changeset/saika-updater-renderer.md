---
"@sasakiuri/saika-updater": minor
---

Add `useAppUpdate` under `/renderer` and `InstallLifecycle` under `/main`. React 19 is a peer dependency. Ignore superseded state reads and prevent an action from a previous update source from changing the current error or busy state.
