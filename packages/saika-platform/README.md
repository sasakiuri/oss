# Saika Platform

Electron main-process parts shared by Saika Lane, Director and Vista. Each part is its own subpath, so an application
imports only what it uses. The package depends only on Electron, Node.js builtins and Zod; renderer and preload code
must not import it.

| Import                                         | Contents                                                          |
| ---------------------------------------------- | ----------------------------------------------------------------- |
| `@sasakiuri/saika-platform/files`              | `replaceFile`, `replaceFileSync`: durable replacement of one file |
| `@sasakiuri/saika-platform/module-catalog`     | `moduleFactory`, `prepareModules`: checked service injection      |
| `@sasakiuri/saika-platform/window`             | `protectWindow`: keeps a window on the page main loaded into it   |
| `@sasakiuri/saika-platform/publication-window` | `openPublicationWindow`: the enrolled Results Book display viewer |
| `@sasakiuri/saika-platform/record-crashes`     | `recordCrashes`: logs main-process crashes without handling them  |
| `@sasakiuri/saika-platform/serial-queue`       | `SerialQueue`: runs operations one at a time in call order        |

Lane and Director bind `moduleFactory` to their own service registry and module output. The resulting
`defineModule` infers the registration context from each module's `deps`. The loader calls `prepareModules` once
with the full catalog. Duplicate names and unavailable services fail before registration starts. Each prepared
module reads only its declared services when the loader calls `register()`. The application collects its own
event rules, lifecycle entries or disposers. A failure during registration leaves earlier registrations in place.

`protectWindow` denies new windows, webviews and permission requests, and blocks navigation away from the loaded
page; reloading that page stays allowed. Director keeps its own `hardenBrowserWindow`, which allows webviews and
permission requests.

`openPublicationWindow` opens the Results Book display named by the `--results-book-display` switch as a read-only
child of a role window. The display file is JSON with an HTTPS `origin` and the SHA-256 `viewerFingerprint` of the
client certificate to present. The viewer uses its own session, accepts only `GET` requests to that origin and its
`wss://…/subscriptions` socket, and refuses navigation, redirects, webviews, permissions and downloads. A failure is
shown in a dialog on the role window.

`replaceFile` writes the content to a new temporary file next to the target, flushes it and renames it over the
target, so a reader or a crash sees the old or the new content. A failure before the rename keeps the old content
and removes only a temporary file created by that operation. If the name is already in use, the existing file
stays intact. On Windows a rename refused with `EPERM`, `EBUSY` or `EACCES`, as an antivirus or
indexer holding the new file causes, is retried for up to 150 ms. On POSIX the directory is flushed after the rename;
the result reports `durable: false` with the error when that fails, because the content was already replaced. Without
a `mode` option the new file keeps the permissions of the file it replaces. Vista's state document, Lane's
`settings.json` and Lane's Vista archives use it. Director's exports keep their own writer, which moves the previous
file aside so an export lock can guard the rename, and the Vista credentials in `saika-protocol` keep a minimal
writer of their own, since that package uses only Node.js builtins.

`recordCrashes` passes each uncaught main-process exception, including an unhandled rejection that Node raises as
one, to the application's log. It does not change what happens next: Lane and Vista keep Electron's default error
dialog, and Director keeps its own handlers, which log, show an error and exit.

`SerialQueue.run` rejects only the caller of a failed operation; later operations still run. `settled()` waits for
the work submitted so far.

From the repository root:

```sh
npm run test --workspace=@sasakiuri/saika-platform
npm run typecheck --workspace=@sasakiuri/saika-platform
npm run lint --workspace=@sasakiuri/saika-platform
npm run depcruise --workspace=@sasakiuri/saika-platform
```
