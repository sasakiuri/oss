# Saika Protocol

Wire contracts shared by the Saika applications: MQTT schemas, payload types, command validation, topics and
Vista transport. Application policies and competition rules belong to the applications or `@sasakiuri/saika-rules`.

Use a message-family subpath for a focused dependency:

```ts
import { CompetitionCuePayloadSchema } from '@sasakiuri/saika-protocol/CompetitionCue';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

const cue = CompetitionCuePayloadSchema.parse(receivedPayload);
const topic = mqttTopics.competitionCue(cue.competitionId);
```

The root export is available for consumers that need several message families.

`parseMqttEndpoint()` in `@sasakiuri/saika-protocol/mqtt-endpoint` accepts an `mqtt://` or `mqtts://` address
with a host, an optional port and an optional trailing slash. Use ASCII host names or bracketed IPv6 addresses.
The parser returns `null` for embedded credentials, paths, queries and fragments. Pass the returned connection
fields to MQTT.js with the application's client ID and credentials supplied separately.

`mqttTopics` builds every MQTT topic and `mqttTopicFilters` the wildcard subscriptions. `parseMqttTopic()`
returns a received topic's builder name as `kind` with its identifiers exactly as received, including empty ones.
For a topic with a fixed suffix, the suffix table for its scope defines both the builder and the parsed kind.
`MQTT_COMMAND_ACTIONS` maps each command action to its topic scope and schema; `commandSchemasForScope()` selects
the schemas of one scope from a schema set. Topic strings and action names are a released contract, pinned by
golden tests.

`LaneQuery` defines the Lane query requests and the result of each method. Lane parses a result with its schema, so
the response carries only the keys the schema lists, in that order, whatever the Lane's own IPC data holds.

`createCommandSchemas()` requires non-empty issuer labels by default. Lane calls it with `z.string()` to preserve
legacy empty-label acceptance. This only selects label validation; command authorization remains application-owned.
The package version is independent from the protocol versions contained in messages.

From the repository root:

```sh
npm run test --workspace=@sasakiuri/saika-protocol
npm run typecheck --workspace=@sasakiuri/saika-protocol
npm run lint --workspace=@sasakiuri/saika-protocol
npm run depcruise --workspace=@sasakiuri/saika-protocol
```

Portable schemas depend only on local contract modules and Zod. The Node-only subpaths are `vista-node` and
`v3-node/*`. Keep them out of renderers. Import the spectator HTTP client, listener and multicast discovery
from `@sasakiuri/saika-protocol/vista-node`. Its implementation modules are private. The client shares a single
three-second deadline across identity lookup and the application request. Each listener owns its replay
history and checks for pairing changes before dispatch and before sending the response.

`Vista` defines complete versioned display snapshots, source identities, exact
target definitions, shooting histories and result publication state. `VISTA_CATALOG_PATH` and
`vistaSnapshotPath()` build the source API paths, `parseVistaSourcePath()` reads them back, and
`VISTA_PROTOCOL_VERSION` is the version every identity and snapshot carries. `VISTA_EVENT_CODES` lists the events
a Vista definition can describe. See
[Vista display data](../../ARCHITECTURE.md#vista-display-data) for acquisition, storage, and permissions.

Vista transport accepts requests within a 30-second clock window to limit replay. Keep the clocks on both
PCs synchronized within that window, including on an offline venue LAN. An authenticated expired request
reports that it expired or the device clocks are out of sync; synchronize both PCs and retry. This transport
requirement is separate from the display's countdown synchronization checks.

For message changes and compatibility checks, see the
[contribution guide](../../CONTRIBUTING.md#changing-application-code).

## Version 3

Import wire payload types from `@sasakiuri/saika-protocol/v3`. The schema, reference
and operation registries, fixtures and OpenAPI document are available under
`@sasakiuri/saika-protocol/v3/contracts/*`. The runtime modules are:

| Import                     | Contents                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `v3/json`                  | Restricted JSON reader, canonical UTF-8 serializer and `canonicalWireValue`                 |
| `v3/source-time`           | Source-local time candidates and their check against instants                               |
| `v3/clerk-attribution`     | Projection of legacy clerk attribution fields                                               |
| `v3-node/node-credentials` | A desk enrollment's credential files and the TLS and authentication options of its requests |
| `v3-node/tls-identity`     | Node TLS public key pinning and certificate time checks                                     |
| `v3-node/wire-digest`      | `wireDigest`: the `sha256:` digest of a value's canonical wire bytes                        |

saika-node loads these modules without a build step and ships them on the office media, one file per subpath
(see its [office installation](../saika-node/README.md#prepare-an-offline-installation)). Each must therefore be
erasable TypeScript that imports only `node:` builtins and other runtime modules by their package subpath, never by
a relative path; `tests/v3-runtime-modules.test.ts` checks this. Add a new module as a named `./v3/*` or
`./v3-node/*` export. `contracts/v3/wire.ts` is imported for types only.
Use the enrolled Node's capabilities to discover implemented commands.

Director and the Node office client read desk enrollments as v3 records. Use UTF-8 JSON with unique property
names and at most 256 KiB per record. Each local CA bundle, client certificate and private key file can contain
up to 1 MiB. The bearer file may contain up to 4 KiB including whitespace. The token itself must be 32 to 512
URL-safe characters. Use regular files so opening a desk never waits for a pipe.

Run `npm run api:generate -w @sasakiuri/saika-protocol` after editing the schema and
`npm run api:check -w @sasakiuri/saika-protocol` to verify the generated types and
operation registry. Each registry entry's `status` is `IMPLEMENTED` or `NOT_IMPLEMENTED`; an optional
`note` describes the implemented scope. A value set used in more than one place is a named `$defs` entry referenced
with `$ref`, so the generated types name it. The protocol tests validate the command shape fixtures
against the schema with Ajv, as saika-node does. Appointments, rule adoption, private access and the
state of the ledger require separate checks.

The [venue case register profile](../saika-node/venue-exchange.md#wire-profile)
defines the MQTT v3 topics, signed handshake, window and checkpoint digest vector.
