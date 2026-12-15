# @sasakiuri/saika-updater

Private workspace package providing application update state and the shared
Electron update service for Lane, Director, and Vista.

- Import update schemas, DTO types, and error summaries from `@sasakiuri/saika-updater`.
- Lane and Director define their update IPC procedures with `createUpdaterContract` from `@sasakiuri/saika-updater/ipc`.
- Import `UpdaterService` and its configuration types from `@sasakiuri/saika-updater/main` in the main process.
- Each application supplies its update metadata namespace and the checks required before installation.
- Director and Vista pass `InstallLifecycle.prepare` from `@sasakiuri/saika-updater/main` as `beforeInstall` and
  report updater errors to `InstallLifecycle.recover`. Preparation stops the application and then releases the
  single-instance lock. The first error after that shows the failure and restarts the current version, because its
  services have stopped. Lane does not stop before installing: it releases the lock and takes it back if the
  installation fails, and keeps running.

Run the service and state tests, and the dependency check that keeps the root export free of Electron,
electron-updater and Node modules, from the repository root:

```sh
npm test -w @sasakiuri/saika-updater
npm run depcruise -w @sasakiuri/saika-updater
```
