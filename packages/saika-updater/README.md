# @sasakiuri/saika-updater

Private workspace package providing application update state and the shared
Electron update service for Lane, Director, and Vista.

- Import update schemas, DTO types, and error summaries from `@sasakiuri/saika-updater`.
- Lane, Director and Vista define their update IPC procedures with `createUpdaterContract` from
  `@sasakiuri/saika-updater/ipc`; Vista passes its existing channel names.
- Their update panels use `useAppUpdate` from `@sasakiuri/saika-updater/renderer` with an `AppUpdateSource` (the
  update event and the read, check and install calls). The hook subscribes before reading. A new request or state
  notification supersedes older replies and failures. The busy flag stays set until every check and installation
  for this source finishes. Switching sources clears the previous state, permissions and failure. The hook shows
  the latest request failure or the error of an `error` state. React is a peer dependency of this subpath only.
- Import `UpdaterService` and its configuration types from `@sasakiuri/saika-updater/main` in the main process.
  The service owns provider events, pending requests, timestamps and notifications. Keep the rules for
  release metadata, progress and retry permissions in `src/updateTransitions.ts`. Each transition returns
  a fresh snapshot so an observer can retain an earlier one. Late progress reports cannot undo a completed
  check, download or error. A downloaded release never inherits notes or byte counts from another version.
- Each application supplies its update metadata namespace and the checks required before installation.
  If the updater reports an error while confirmation or shutdown is pending, the service lets preparation
  settle, reports the failure and rejects all callers without starting the native installer.
- On Linux, the installer copies the downloaded AppImage into a private directory and verifies that copy against
  the SHA-512 checksum held by electron-updater. Missing or mismatched checksums and symbolic links stop installation
  before the current executable is replaced. The release metadata and its distribution channel must be trusted.
- Director and Vista pass `InstallLifecycle.prepare` from `@sasakiuri/saika-updater/main` as `beforeInstall` and
  report updater errors to `InstallLifecycle.recover`. Preparation stops the application and then releases the
  single-instance lock. The first error after that shows the failure and restarts the current version, because its
  services have stopped. Lane does not stop before installing: it releases the lock and takes it back if the
  installation fails, and keeps running.

Run the service, state and hook tests, and the dependency check that keeps the root and renderer exports free of
Electron, electron-updater and Node modules, from the repository root:

```sh
npm test -w @sasakiuri/saika-updater
npm run depcruise -w @sasakiuri/saika-updater
```
