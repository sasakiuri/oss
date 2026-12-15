# Saika Platform

Electron main-process parts shared by Saika Lane, Director and Vista. Each part is its own subpath, so an application
imports only what it uses. The package depends only on Electron, Node.js builtins and Zod; renderer and preload code
must not import it.

| Import                                         | Contents                                                          |
| ---------------------------------------------- | ----------------------------------------------------------------- |
| `@sasakiuri/saika-platform/window`             | `protectWindow`: keeps a window on the page main loaded into it   |
| `@sasakiuri/saika-platform/publication-window` | `openPublicationWindow`: the enrolled Results Book display viewer |
| `@sasakiuri/saika-platform/serial-queue`       | `SerialQueue`: runs operations one at a time in call order        |

`protectWindow` denies new windows, webviews and permission requests, and blocks navigation away from the loaded
page; reloading that page stays allowed. Director keeps its own `hardenBrowserWindow`, which allows webviews and
permission requests.

`openPublicationWindow` opens the Results Book display named by the `--results-book-display` switch as a read-only
child of a role window. The display file is JSON with an HTTPS `origin` and the SHA-256 `viewerFingerprint` of the
client certificate to present. The viewer uses its own session, accepts only `GET` requests to that origin and its
`wss://…/subscriptions` socket, and refuses navigation, redirects, webviews, permissions and downloads. A failure is
shown in a dialog on the role window.

`SerialQueue.run` rejects only the caller of a failed operation; later operations still run. `settled()` waits for
the work submitted so far.

From the repository root:

```sh
npm run test --workspace=@sasakiuri/saika-platform
npm run typecheck --workspace=@sasakiuri/saika-platform
npm run lint --workspace=@sasakiuri/saika-platform
npm run depcruise --workspace=@sasakiuri/saika-platform
```
