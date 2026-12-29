# Saika Platform

Electron main-process parts shared by Saika Lane, Director and Vista. Each part is its own subpath, so an application
imports only what it uses. The package depends only on Electron, Node.js builtins and Zod; renderer and preload code
must not import it.

| Import                                         | Contents                                                          |
| ---------------------------------------------- | ----------------------------------------------------------------- |
| `@sasakiuri/saika-platform/dev-server`         | `resolveDevServerUrl` checks the local development origin         |
| `@sasakiuri/saika-platform/event-bus`          | `SynchronousEventBus` delivers typed events in registration order |
| `@sasakiuri/saika-platform/files`              | `replaceFile`, `replaceFileSync`: durable replacement of one file |
| `@sasakiuri/saika-platform/module-catalog`     | `moduleFactory`, `prepareModules`: checked service injection      |
| `@sasakiuri/saika-platform/window`             | `protectWindow` and `isCurrentMainFrame` for Electron windows     |
| `@sasakiuri/saika-platform/publication-window` | `openPublicationWindow`: the enrolled Results Book display viewer |
| `@sasakiuri/saika-platform/record-crashes`     | `recordCrashes`: logs main-process crashes without handling them  |
| `@sasakiuri/saika-platform/serial-queue`       | `SerialQueue`: runs operations one at a time in call order        |
| `@sasakiuri/saika-platform/sqlite-files`       | `prepareSqliteFiles` checks a database and its SQLite sidecars    |
| `@sasakiuri/saika-platform/private-log`        | `appendPrivateLog`, `openPrivateLog` and `privateLogSize`         |

Packaged applications always load the bundled renderer. In development, `resolveDevServerUrl` accepts an HTTP or
HTTPS root on `localhost`, `127.0.0.1` or `[::1]`, with an optional port.

Keep the entire user data directory private to the operating system account running the app. On Windows, check the
inherited ACL before use. Call `prepareSqliteFiles` before the first database connection. It refuses orphaned SQLite
sidecars and linked files. The log helpers check the destination on each open, including after rotation. New logs
and databases use mode `0600` on POSIX. Existing files lose group and other permissions when opened by these helpers.
Close the descriptor returned by `openPrivateLog` when the stream finishes.

`SynchronousEventBus` uses each application's event registry. A subscription receives the payload whose
`type` matches its name. Registering the same function twice for one name produces one call. Unsubscribing a
listener before its turn skips it even during delivery. When a listener throws, the bus reports the error to
the application's logger and continues with the next listener.

Lane and Director bind `moduleFactory` to their own service registry and module output. The resulting
`defineModule` infers the registration context from each module's `deps`. The loader calls `prepareModules` once
with the full catalog. Duplicate names and unavailable services fail before registration starts. Each prepared
module reads only its declared services when the loader calls `register()`. The application collects its own
event rules, lifecycle entries or disposers. A failure during registration leaves earlier registrations in place.

`protectWindow` blocks new windows, webviews, redirects, subframe navigation and navigation away from the page
loaded by main. The same page can reload. Permissions are denied by default. Director opts the operator and
protest form windows into clipboard writes from their main frame for the copy buttons. Other windows sharing
their session cannot use that permission. Before checking the window's role, each application checks that the
IPC sender is still its live, attached main frame with `isCurrentMainFrame`.

`openPublicationWindow` opens the Results Book display named by the `--results-book-display` switch as a read-only
child of a role window. Keep the enrollment in a regular UTF-8 JSON file of at most 64 KiB without links.
Specify only the HTTPS `origin` and the SHA-256 `viewerFingerprint` of the client certificate to present, each
exactly once. Each opening uses a new in-memory session so that a change of viewer cannot reuse a previous
client certificate, connection or cookie. After changing an enrollment, close the old display and restart
the role app to load the new file. The viewer accepts only `GET` requests to that origin and its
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
