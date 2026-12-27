# Saika IPC

Typed IPC between the main, preload and renderer processes of Saika Lane, Director and Vista. A contract names the
channels of one namespace and the Zod schemas of their inputs and outputs; the applications derive their handler and
bridge types from it.

| Import                          | Contents                                                               | Used by                 |
| ------------------------------- | ---------------------------------------------------------------------- | ----------------------- |
| `@sasakiuri/saika-ipc`          | `defineContract`, `command`, `query`, events, response schemas         | main, preload, renderer |
| `@sasakiuri/saika-ipc/renderer` | CSP-compatible Zod initialization                                      | renderer                |
| `@sasakiuri/saika-ipc/preload`  | `createProcedureBridge`, `createProcedureBridges`, `createEventBridge` | preload                 |
| `@sasakiuri/saika-ipc/main`     | `IpcProcedureRegistry`, `failedResponse`, `toIpcError`                 | main                    |

```ts
import { command, CommandResponseSchema, defineContract } from '@sasakiuri/saika-ipc';
import { createProcedureBridge } from '@sasakiuri/saika-ipc/preload';

export const sessionContract = defineContract('session', {
  resetSession: command(CommandResponseSchema), // channel 'session:resetSession'
});

const session = createProcedureBridge(ipcRenderer, sessionContract);
await session.resetSession();
```

Make `import '@sasakiuri/saika-ipc/renderer';` the first import of each renderer entry point.
It disables Zod's dynamic code generation in that renderer before any schema is constructed.
Keep the renderer policy at `script-src 'self'`.

The root and `/preload` load only Zod, so renderers and sandboxed preload scripts can import them; the preload bridge
calls the `ipcRenderer` the application passes in. `/main` converts thrown values into the IPC error object:
errors that `isDomainError` accepts keep their code and metadata, others get `UNKNOWN_ERROR`, and packaged builds
omit stack traces.

`createProcedureBridges` builds the renderer namespaces from the application's contract map. A procedure bridge takes the
input accepted by the Zod schema. Its main-process handler receives the parsed value, including defaults and
transformations. For response data, `InferHandlers<C>` accepts the input to the
response schema when the router returns its parsed value. `InferHandlers<C, 'received'>`
requires data assignable to both sides of the schema when the router forwards the original response.
Event subscriptions validate payloads and remove their own listener on unsubscribe. Lane selects the received object
after validation. Director selects the parsed value, including schema transformations.

Each declared name maps to its own channel and bridge method, including names shared with `Object.prototype`.
The main-process registry requires a callable own property for every procedure on the handler map before installing
any channels. It removes channels installed by that attempt if Electron rejects a registration.

Lane and Director call `registerResponses` with a `ProcedureResponsePolicy`. Both check the calling window
and raw payload first. A denied request returns `IPC_FORBIDDEN` immediately, even on a void command.
For admitted requests, the listener validates input before invocation middleware runs, wraps the handler
result, and validates both success and failure responses. Invalid queries
carry `data: null` and failed commands omit data. A response that fails validation is replaced once, even if
the schema rejects the error envelope itself. The output mode matches the handler type. Lane selects
`received` and Director selects `parsed`. Each application's router owns its error catalog and logging.
Director applies invocation middleware before calling a handler. For a restricted read, the access
check supplies a projection for that invocation. The listener applies it after middleware completes
and validates the projected value before returning it to the window.

Vista uses `register` directly. Its operator and audience procedures return values without a response
envelope. Vista passes an `IpcInvoker` to `createProcedureBridge` to validate those responses in preload.

From the repository root:

```sh
npm run test --workspace=@sasakiuri/saika-ipc
npm run typecheck --workspace=@sasakiuri/saika-ipc
npm run lint --workspace=@sasakiuri/saika-ipc
npm run depcruise --workspace=@sasakiuri/saika-ipc
```
