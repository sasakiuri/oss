# Venue case register exchange

An ACTIVE Node can send or receive administrative filing markers for one workspace and meet. A marker identifies an immutable intake, submission or procedural revision, including referrals and closure. It contains the case ID, local receipt number, revision and case digest. The receiving ledger records the source Node and epoch. Only the originating Node owns the case and its original filings. The venue stream has no command handler.

## Enroll venues

Use a regular UTF-8 JSON file of at most 256 KiB for venue enrollment. Use the v3 JSON profile
with unique property names throughout, including peer entries. Specify a secure MQTT origin or
WebSocket endpoint without credentials, query or fragment. Percent-encode spaces in WebSocket paths.
The request, permit and stop receipt exchanged with the independent witness use the same JSON
profile and must each fit in 8 KiB.

Set `venueSync` in the Node configuration to the path of a separate, locally protected JSON file. Paths inside that file resolve relative to it. Provision a client certificate for the MQTT broker with the node UUID as its subject CN, a broker CA, and a separate Ed25519 signing key. Verify each peer's Ed25519 public key fingerprint and store epoch out of band with its operator. The fingerprint is the lowercase hex SHA-256 of the DER SubjectPublicKeyInfo. The allowed directions apply to all case-register markers in the configured meet, including historical ones. Protect the broker and its network as participants with access to these markers. Use distinct identities per venue.

```json
{
  "workspaceId": "00000000-0000-0000-0000-000000000001",
  "meetId": "00000000-0000-0000-0000-000000000002",
  "nodeId": "00000000-0000-0000-0000-000000000003",
  "storeEpoch": "00000000-0000-0000-0000-000000000005",
  "broker": "mqtts://venue-broker.example:8883",
  "caFile": "broker-ca.pem",
  "certificateFile": "venue-client.pem",
  "keyFile": "venue-client.key",
  "signingKeyFile": "venue-signing.key",
  "peers": [
    {
      "workspaceId": "00000000-0000-0000-0000-000000000001",
      "meetId": "00000000-0000-0000-0000-000000000002",
      "nodeId": "00000000-0000-0000-0000-000000000004",
      "storeEpoch": "00000000-0000-0000-0000-000000000006",
      "publicKeyFile": "peer-signing.pub",
      "sendCaseRegister": true,
      "receiveCaseRegister": false
    }
  ]
}
```

Confirm the peer's workspace and meet with its operator and put those IDs in its `peers` entry. Startup rejects a peer whose declared workspace or meet differs from the local enrollment. Existing entries that omit either ID inherit it from the exchange configuration.

When the venue permits port 443, set `broker` to the MQTT WebSocket endpoint tested with its administrator, such as `wss://venue-broker.example/mqtt`. Verify the hostname, path, broker CA and client certificate together. The Node reconnects to that configured endpoint. It keeps new filings locally while the broker is unavailable. Each Node retries after a randomized interval, initially one to two seconds. The interval increases exponentially to a maximum of 30 seconds and resets after the broker accepts the subscriptions.

At the receiving venue, configure the opposite direction and the sender's verified public key. Restrict the broker listener to MQTT 5 over TLS with required client certificates. Configure certificate CN as the MQTT authorization principal, and permit each enrolled venue to publish on its own source topics and subscribe to its own destination topics. For Mosquitto, set `require_certificate true`, `use_identity_as_username true`, `allow_anonymous false`, configure the CA and broker certificate/key, and load an ACL file. For a dedicated meet broker, example ACL patterns follow. Replace `WORKSPACE_UUID` with the enrolled workspace. Use separate per-principal ACL entries when the broker serves multiple workspace membership lists.

```text
pattern write saika/v3/WORKSPACE_UUID/venues/+/from/%u/+
pattern read saika/v3/WORKSPACE_UUID/venues/%u/from/+/+
```

Check progress locally. The summary gives each recorded stream's durable position, verified outbound acknowledgments and holds. For each stream, `persistedThrough` is the last sequence stored continuously from 1, and `highestStoredSeq` is the largest sequence present. If those values differ, inspect the missing range against an independent archive. An `UNRECOVERABLE_RANGE` hold preserves the last acknowledged position until the operators reconcile the missing markers. A `STORE_REGRESSION` hold at reconnection means the receiver is missing a marker that the sender already counted as received. Compare the sender’s receipt with the receiver’s contiguous position. The optional query pages through markers of the peer's currently enrolled epoch.

Use `node packages/saika-node/src/venue-sync/status.mjs --config node.json --summary` for the operations terminal. A broker disconnection appears once with its meet, origin, priority, responsible operator, next action and pending marker count per enrolled sending destination. After reconnecting, the report tracks acknowledgements through the position recorded at reconnect. Later filings do not reopen that incident. A missing local sequence or inconsistent acknowledgement makes the pending count unknown. The JSON output includes the same details under `connectionIncident` while the incident is open.

The `Current backlog` line for each sending destination includes filings accepted after reconnection. In JSON, `deliveryBacklog` lists the destination, epoch, confirmed position and pending count. When the ledger has no recorded sending destinations or the local identity is in conflict, the summary omits these lines.

After a graceful shutdown, `lastShutdown` identifies the local node and epoch, the stop time, the last contiguous filing and the highest stored sequence. Each destination shows its last confirmed position and the number still awaiting receipt at shutdown. The summary displays those saved values after restart. A crash or an older build may leave only an earlier shutdown record, so compare its timestamp with the stop you are investigating.

```sh
npm run venue:status -w @sasakiuri/saika-node -- --config /venue/node.json
npm run venue:status -w @sasakiuri/saika-node -- --config /venue/node.json --peer PEER_UUID --after 0 --limit 50
```

A venue desk needs a process-specific permit to exercise office authority, including appointments, rulings and publication. Case intake and evidence filing remain available during a partition. A custodian keeps the permit register on a separate computer with restricted access. Keep its database and private key outside Node images and backups. Use a single current register for each enrolled identity.

1. On the custodian computer, run `node packages/saika-node/src/venue-authority-witness.mjs init WITNESS.sqlite WORKSPACE_UUID NODE_UUID`. Put the returned `venueAuthorityWitnessPublicKey` in the top-level Node configuration before deploying the venue. The venue ledger retains that key.
2. Start the venue Node. Copy `LEDGER.authority-request.json` from beside the ledger to the custodian. After checking the workspace, meet, Node and epoch, run `node packages/saika-node/src/venue-authority-witness.mjs permit WITNESS.sqlite REQUEST.json`. Save its JSON output as `LEDGER.authority-permit.json` beside that ledger. The permit is valid for this process alone.
3. On orderly shutdown the Node writes `LEDGER.authority-stopped.json` after closing its ledger. Return this signed receipt to the custodian and run `node packages/saika-node/src/venue-authority-witness.mjs release WITNESS.sqlite STOPPED.json` before issuing the next permit. A lost connection or a crash leaves the existing permit outstanding. If the signed stop receipt is unavailable, keep the affected identity on hold and reconcile and physically isolate the installation before enrolling a replacement identity.

If the broker reports that another connection used the same client ID (MQTT 5 reason 0x8E), the displaced office records the conflict and stops its register exchange. It returns `VENUE_IDENTITY_CONFLICT` for new commands that exercise office authority. This hold persists across restart, including when venue sync is disabled. Local filings, queries and replay of previously committed requests remain available to authorized users. Run the status summary on the affected office. Isolate both installations, reconcile their originals and revoke the duplicated broker credentials. Re-enroll the verified office with the exact previous epoch, a new epoch and signing key, and have its peers verify the replacement. Historical incidents remain in the JSON status under `identityConflicts`. A connection loss without a broker reason continues to be reported as a disconnection.

After restoring an archive, inspect it in RECOVERY. Reconcile the source originals, peer positions and independent archive with the responsible operators. Keep the old writer isolated. Enroll a recovered writer under a new verified store epoch after this review. When changing an existing local or peer epoch on an active ledger, include its exact `previousStoreEpoch` in the corresponding identity object. The previous identity, holds and streams remain in the ledger. A signing key change also needs a new epoch. An archived ledger carrying a recovery hold requires its own recovery procedure. Stop and restart the Node to apply configuration or remove a peer. RECOVERY and REPLAY have no venue broker connection.

To recover the case register received from a peer, initialize the ledger for the re-enrolled office and stop its Node. Supply the independently retained digest of the predecessor's backup. The replacement checks the original signed records and issues a signed receipt for the contiguous prefix it holds.

```sh
node packages/saika-node/src/venue-recovery.mjs restore --config receiver.json --peer SENDER_ID --archive BACKUP --sha256 ARCHIVE_SHA256 > receipt.json
```

Transfer the receipt to the sending office. With its Node stopped, confirm the prefix against its source ledger and the replacement's enrolled public key.

```sh
node packages/saika-node/src/venue-recovery.mjs confirm --config sender.json --peer RECEIVER_ID --receipt receipt.json
```

Restart both Nodes to exchange records after the confirmed position. The status summary lists recovery receipts under `recoveredPrefixes`. Subsequent signed delivery acknowledgments appear under `receipts`.

## Wire profile

The profile identifier is `saika.venue.case-register.v1`. The machine-readable types live in the [v3 schema](../saika-protocol/contracts/v3/wire.schema.json). All hashes use SHA-256 over canonical UTF-8 bytes of the given JSON value, formatted as `sha256:` followed by lowercase hex. Use the restricted JCS profile, ASCII object keys, canonical decimal counter strings and the original Unicode values. Denote this digest by `H(value)` below.

- Use MQTT 5 QoS 1, clean sessions, retain false for every publish, retain-as-published for subscribers and no retained history on subscription. Topic names are case-sensitive. Maximum wire packet size is 256 KiB. Use one topic per ordered pair and frame kind: `saika/v3/{workspaceId}/venues/{receiverId}/from/{senderId}/{kind}`. Kinds are `hello`, `challenge`, `proof`, `accept`, `record`, `receipt` and `reject`. Replies reverse the sender and receiver. Endpoints agree the workspace, meet, both node IDs, signing keys and epochs before connecting.
- The payload is one UTF-8 `VenueSyncEnvelope`. Include its schema version, workspace, meet, sender ID and epoch, receiver ID and epoch, kind and corresponding typed body. Sign canonical JSON bytes of `{"domain":"saika.venue.case-register.signature.v1","topic":T,"envelope":E}` with Ed25519, where `T` is the actual MQTT topic and `E` is the envelope without the signature property. Encode the 64 signature bytes in unpadded base64url as `signature`. Verify route, identity, epoch, kind/body match, schema constraints and signature on every frame.
- Compute `capabilityDigest = H({"profile":"saika.venue.case-register.v1","wireMajor":3,"windowLimit":64})`. To obtain `sourceStreamId`, take the first 16 raw SHA-256 bytes of canonical `{"domain":"saika.venue.case-register.stream.v1","workspaceId":W,"meetId":M,"senderId":S}`, set the high nibble of byte 6 to 8 and the high two bits of byte 8 to binary 10, and format as a lowercase UUID in network byte order. Epoch is a separate part of stream identity. Each source allocates contiguous sequence numbers starting at 1. Its receiver never republishes those markers as its own.
- The sender's `SyncHello` names the single stream, capability digest and first unacknowledged sequence. Generate a fresh request UUID, a 32-byte random nonce encoded as unpadded base64url, and a UTC expiry at most 30 seconds in the future. The receiver's signed `SyncChallenge` binds the request via `helloDigest = H(helloBody)`, a fresh 32-byte base64url nonce, its ID and epoch, and an expiry no later than the hello expiry. Keep the venue clocks synchronized. Retransmit the same handshake bodies while live.
- The sender verifies the challenge and answers with signed `SyncProof` containing the request ID and `transcriptDigest = H({"hello":helloBody,"challenge":challengeBody})`. The receiver verifies proof and both nonces while the challenge is live and checks it has durably received every sequence below `fromSeq`. A signed `SyncAccept` establishes fresh session and window UUIDs and binds the transcript, request, receiver epoch, stream, first sequence and capability digest. Both parties begin data processing only for this accepted window. The reference Node renews after 64 consecutive records or 120 seconds. When the receiver confirms the last record in a full window and the sender has more filings, the sender immediately negotiates the next window. If the broker disconnects during negotiation, a running Node retries the same request and proof while the challenge is live. The receiver can return the same acceptance after it verifies the proof again. After a completed window disconnects, a challenge expires, or a Node restarts, negotiate a fresh window from the latest durable application receipt.
- For each sequence send a `VenueRecord` carrying session, window, stream, `seq`, the marker and `eventDigest = H(marker)`. The sender keeps one delivery awaiting a signed application receipt per ordered pair and retries after two seconds. The receiver checks sequence continuity, the marker digest and the immutable pair of case ID and case revision. Its SQLite transaction durably stores the marker and original signed frame before emitting a receipt. A repeated identical sequence can be acknowledged again.
- The application `Receipt` covers the contiguous range from the accepted `fromSeq` through the stored sequence `persistedThrough`. Its `receiptRevision` equals `persistedThrough` in this profile. Its `checkpointDigest` is `H({"workspaceId":W,"meetId":M,"senderId":S,"senderStoreEpoch":SE,"receiverId":R,"receiverStoreEpoch":RE,"sourceStreamId":stream,"fromSeq":first,"throughSeq":last,"entries":[{"seq":n,"eventDigest":hash},...]})`. Entries include every sequence from first to last in numeric order. Each `seq`, `first` and `last` is a canonical decimal string. Both endpoints reconstruct the explicit range manifest from their retained delivery records.
- The sender accepts a receipt from the expected receiver and epoch for its active session, window and stream, up to a sequence actually sent, after recomputing the manifest. A broker PUBACK releases transport capacity only. Lower receipt revisions leave the position unchanged. Equal revisions with conflicting content, newer receipts with a lower position, and unavailable source ranges place the affected direction on hold. The first valid receipt at a higher position is persisted with its signed frame. A hold survives restart. Operators can inspect the reason and preserve evidence during reconciliation. Successful exchanges retain originals and outbox history.

### Batched case-register delivery

For a pair of upgraded offices, set `batchCaseRegister` to `true` in each office's peer entry. Enable it when both offices support the profile. Peers without this setting continue to use the single-record profile. A signed capability mismatch keeps the pending records in the originating ledger.

The batch profile uses the same stream, window limit, topics, signatures, checkpoint manifest and receipt semantics. Its capability digest is `H({"profile":"saika.venue.case-register.batch.v1","wireMajor":3,"windowLimit":64})`. The receiver can accept a single-record Hello or the enabled batch Hello and echoes the selected digest in its signed acceptance. The sender verifies that digest against its own Hello.

Within an accepted batch window the sender can transmit up to 64 contiguous records in one QoS 1 publication. A single record uses the normal signed envelope. For two or more, the payload is a `VenueCaseRegisterBatch` JSON array of padded standard-base64 strings, each containing the original signed envelope for the actual record topic. The normal 256 KiB wire limit applies to the entire payload. The receiver verifies each envelope, the shared session and window, the consecutive sequence numbers and the marker digests. It stores the original signed frames in one transaction and returns one signed receipt through the last committed marker. Missing records or a storage failure prevent a partial acknowledgement. Following a lost receipt the sender retries from its last confirmed contiguous position.

### New filing notices during recovery

Set `liveCaseNotices: true` alongside `batchCaseRegister: true` in the reciprocal peer entries. The offices negotiate signed notices alongside their batched register transfer. A peer offering only the batch profile can continue transferring original records.

A notice identifies the most recent filed case and sequence. Each directed route keeps one pending notice and one pending recovery frame. A newer notice replaces an unsent notice. When both queues stay ready, the sender dispatches three notices per recovery frame. Each queue rotates among ready peers. The source ledger retains all original records in sequence order.

The receiver retains the latest signed notice per source epoch. Read `liveNotices` or the `Latest filing notice` line in the status summary. Check `streams[].persistedThrough` for the contiguous original records and `receipts` for the acknowledged position.

### Interoperability vector

For workspace, meet, sender, receiver, sender epoch, receiver epoch, case and receipt number respectively, use UUIDs `00000000-0000-0000-0000-000000000001` through `00000000-0000-0000-0000-000000000008`. Use marker type `CASE_REGISTER`, case revision `"1"` and a case digest consisting of `sha256:` followed by 32 repetitions of `ab`.

| Value                           | Expected result                                                           |
| ------------------------------- | ------------------------------------------------------------------------- |
| Stream UUID                     | `c7cb6cc3-1d63-8814-adbc-39da9073ee23`                                    |
| Capability digest               | `sha256:a846f158857246f2bb60b76bff7375a4f02e1fbd6dbe768b46d977d353965ffc` |
| Marker digest                   | `sha256:d1961154a5d6265dcc34d206e157230e894f58973e6cc2b0566fd9318d090dee` |
| Checkpoint for sequence 1 alone | `sha256:ddb52c46c13932e1340e149e4785294acea50504acf758eeb176ace493312341` |

For a checkpoint spanning sequences 9 and 10, use the same marker with `caseRevision` set to `"9"` and `"10"` respectively. The expected digest is `sha256:26a0d794b47d6fdb4287766588602fe0980d659c585b8874244a26d1df451c50`.

The [signed Hello vector](../saika-protocol/contracts/v3/venue-signature-vector.json) contains the verification public key, exact topic and signed envelope for checking an independent implementation.

For an independent signature check, pass the originating office’s verified Ed25519 public key to `archive.mjs compare-origin` with `--origin-key FILE.pem`. The verifier checks each retained receiving packet against the enrolled sender, recipient and epoch, topic, stream, sequence and archived marker. `receiver.verifiedReceivedMarkers` gives the number checked. A missing frame, a different origin key or a changed packet stops verification. Use the separately recorded archive hashes and compare the two durable positions to find withheld records.

The case-marker signature covers the origin and contents. An approved broker can still observe routing and case metadata, delay delivery or discard traffic. A missing final marker requires an independent sender position to detect. An endpoint signing key or a compromised endpoint can produce valid signatures. Continue to use the enrolled, mutually authenticated broker and its topic ACLs for this administrative stream.

### Linux receipt service memory settings

A dedicated Linux venue receipt service can run with the following settings.
They apply to the process that runs the Node service. The old-generation
limit covers the V8 heap. Measure the resident size of the entire process
with the expected number of TLS connections, clients and stored records.

```sh
MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=65536 \
  node --optimize-for-size --max-semi-space-size=1 --max-old-space-size=32 \
  packages/saika-node/src/main.mjs --config venue.json
```

A new distributed ledger uses 1 KiB SQLite pages. An existing ledger keeps its
page size and records. Each venue checkpoints its WAL in the background when
receipt traffic subsides. SQLite's automatic checkpoint remains enabled as a
fallback. Active readers can retain WAL pages until they release their snapshots.
The writer keeps full commit synchronization throughout.

## Simulator originals

### Reviewing recorded scores

Use the offline JSON API in `score-replay.mjs` for a simulation with a fixed
set of score sheets. It writes a separate SQLite file and has no venue connection.
Import with `import DIRECTORY ARCHIVE.json`, inspect with `view DIRECTORY`,
and pass one JSON object per `submit DIRECTORY` on stdin or use an additional
file argument. Keep each directory private. Verify the reviewer's public key
independently before importing. Signatures establish consistency with that key.

The archive contains `format: "saika.score-replay.v1"`, `workspaceId`, `venueId`,
`reviewerKey` (base64 Ed25519 SPKI) and `plans`. Each plan includes numeric
score `frames`, a `paper` and a base64 Ed25519 `signature` of its canonical v3
paper bytes. Use integers for scores in a consistent unit. Each frame identifies
a single source, subject and generation, an increasing revision, the group phase
and participants with their original observation IDs, modes and recording status.

The paper repeats both archive IDs and identifies a unique cell, plan, run,
policy and lifecycle epoch. Its `frames` are the ordered canonical frame digests.
Each `steps` item has a unique `stepId` and a zero-based `first` frame index.
A repeat also names an earlier `recoveryOf` and a reason. Each `entries` item
binds one `observationId` to a `participantId` and an `allowedMode` of
`match` or `sighting`. Unmatched observations require review. Optional `cases`
identify the participant, attempt and individual case for a shared review.

Use the v3 command envelopes for `CreateCell`, `RequestStop`, `ClearStop`,
`EndStep` and `AdvanceStep`. Target the cell, or the venue for a shared stop.
Read the cell revision or venue revision from the view. Within a period,
`NextFrame` takes the current `frameDigest`. For a pending case,
`FileCaseReview` takes a signed `report` with the plan ID, procedure case
`entry` and decision status `notice` (null while pending). Include its
`signature` next to the report. Both local operations require the same envelope,
the archive format and the expected cell revision. Resubmit identical requests
with their original command IDs to retrieve their receipts.

For score categories filed separately, replace the inline entries on the
paper with `sheet` containing `sourceId`, `meetId` and the canonical `digest`
of a file containing `sourceId`, `planId` and `entries`. Use the name
`SOURCE_ID.json` in the private replay directory. The source must match
the archived score frames. Use `serve DIRECTORY` for one local review session.
The first JSON line identifies the process. Send one command per line on
stdin and read one receipt per line on stdout. Preparation and opening must
use the same process. These commands only open archived score sheets.
There is no connection to live services.

`FileScoreChange` accepts a reviewer-signed report naming the plan and
either a cancelled run with its decision ID or an updated selection assessment.
For a selection, the plan pins the scope, publication, edition, source cut,
filed list digest and original result revisions. A correction after opening
keeps the original scores available for review. For an incident reported
during the review, set `onReceipt` on its case requirement. The hold begins
when the first case record arrives.

For a terminal view of several imported venues, pass their directories to
`score-replay-desk.mjs`. Each cell with a separate sheet has a tab. Switching
tabs discards both the pending preview and its confirmation. Compare the
venue, workspace, cell, run, step and plan on the selected tab before opening
the record. Use Q to exit.

For a deferred review, put the interruption timestamp, decision, appointment
ID and generation, grant and principal IDs, manifest ID and digest in the
signed paper's `window`. Supply `CELL_ID.day.json` with a signed `review` and
its `signature`. The review identifies the original run and plan, source
sheet, manifest, and the organizer's archived grant with its postponement
record. The calendar check uses the archived UTC timestamps. Use
`ContinueScoreReview` with the old run ID and decision ID for a `CONTINUE`
review. For `NEW_RUN`, include the new planned run record and file
`CreateResumptionRun`. This preserves the old scores and records the successor
as a separate plan.

### Shared file input

For a single personal score file shared by several virtual stations, use
`solo.mjs init personal --shared --person NAME --device NAME`. Move the new
`personal/registry` directory to a private location for the registrar. Keep
each signing key with its own database. This mode works only with personal
simulator files. It excludes source replacement and broker exchange.

Pass a v3 JSON command to `simulator-registry.mjs submit REGISTRY command.json`.
For each returned `packet`, save just that object and submit the file through
`solo.mjs submit personal packet.json`. Send the full output of
`solo.mjs receipt personal RECEIPT_ID` back to the registrar, who runs
`simulator-registry.mjs receive REGISTRY receipt.json`. Both files must be regular local
JSON files of at most 256 KiB. If a reply goes missing,
use `query REGISTRY COMMAND_ID` to request a signed reading. Submit the original
command again to redeliver a pending change. Use `inspect REGISTRY` to see the
current state. A recovery hold requires reconciling both copies.

1. Use `ClaimResource` with the source instance as both resource and target,
   the chosen cell, and generation `"1"` for the first assignment. Exchange
   both the initial query and the assignment. Wait for `CONFIRMED`.
2. For `ConfirmBinding`, the target is the virtual station UUID. Copy
   `claimId`, `segment`, `receiptId` and `bindingRevision` from `receipt.head`
   into `payload.claimId`, `payload.bindingSegment`, `payload.captureAckId`
   and `expectedControlRevision`. Exchange the packet. Each score file needs
   the `claimId`, `cellId` and `stationId` from `solo.mjs history personal`'s
   `current` entry. Sequence numbers continue across station changes.
3. Use the claim ID as the target for `BeginResourceRelease` and
   `ConfirmResourceReleased`. Supply the current claim ID, epoch and revision
   for each command. Include the reason in the first command. Resolve missing
   sequence numbers and exchange the release packet. Copy the two arrays
   from the registrar's returned `evidence` into the confirmation payload.
   Only a released file can be assigned to the next generation.

### Separate recorder and history

A personal simulator can keep its capture journal and its history on two computers. Initialize the personal profile on each computer. Keep each installation's own profile ID, Node ID, owner epoch, database, TLS key and signing key. Copy the enrolled workspace, meet, person, device, segment, binding, cell and attempt IDs from the capture profile into the new receiver configuration before its first start. The receiver needs an empty personal ledger.

Set `simulatorExchange` in each `node.json` to its local exchange configuration file. Use the broker, certificates and Ed25519 peer keys described above. The exchange's store epoch must match the local owner epoch. Register exactly one peer. On the capture computer set `sendSimulatorSamples: true` and `receiveSimulatorSamples: false`. Reverse those values on the receiver. Keep the exchange configuration with its ledger after enrollment.

Submit the original on the capture computer using `solo.mjs submit`. It stays on local storage while the broker or receiver is offline. After reconnecting, the receiver verifies the signed delivery, the original bytes, and the enrolled simulator stream and generation. Use `solo.mjs history` on the receiver to read the contiguous history. The capture computer advances its delivery position after it receives the receiver's signed storage receipt.

### Replacing a local simulator recording source

On a single-computer solo profile, file the operator's source change with `solo.mjs replace-source PROFILE ORDER.json` and check its delivery with `solo.mjs receipt PROFILE ID`. The order names the enrolled `workspaceId`, `meetId`, `profileId`, `attemptId` and `previousSegmentId`. Supply a new UUID as `changeId`, the previous source's last expected sequence as the decimal string `finalSeq`, and the replacement `device` with kind `SIMULATOR`, name, source instance ID, source generation and stream ID (the same field names as the initial device in the profile). Use the same order bytes for a retry.

`solo.mjs sources PROFILE` lists the required segments and any gaps in a retired source. The new source begins at sequence 1. Both sources retain their original identities. Late records up through the filed boundary fill gaps in the retired segment. History advances when the missing records arrive. After a replacement, use the last history row's `position` as the next `--after` cursor. The paired exchange profile has a fixed source enrollment.

### Spectator timing for a personal simulation

In a solo profile, the Node can keep the official times for one simulated run on the ranking board. Add `spectatorClock` to the profile before starting the Node. Set `runId` to the run UUID, `durationSeconds` to its positive whole-second duration, and `observerKeyFile` and `officialKeyFile` to distinct Ed25519 public keys. Relative key paths are resolved from the profile directory. The ledger pins this registration.

Submit timing reports through the same `solo.mjs submit` inbox and check each receipt. A report contains `format` set to `saika.spectator-clock.v1`, a `statement` and a base64 `signature`. Sign the canonical wire JSON of the object containing only `format` and `statement`. Both statements identify the `workspaceId`, `meetId`, `ownerNodeId` and `runId`. Use UTC with millisecond precision for `occurredAt`.

- The observer signs an `OBSERVED_START` statement after observing the external event. Include the registered `durationSeconds`.
- The official signs a `CONFIRMED_FINISH` statement with the finish time and `openingDigest` from the saved opening receipt. The Node checks the signature, run, opening digest and chronological order before recording the finish.

Use `solo.mjs clock-run PROFILE` to read the meet, run and timed period (`stepId`) with the recorded opening and finish. After the official has confirmed the finish, `solo.mjs next-meet PROFILE NEW_DIRECTORY` enrolls a separate simulation in a new directory. The new meet, run and period each get a new ID. Its registration cites the previous period and the digest of its finish report. Use the new profile and include its `stepId` in both signed timing reports. Each meet keeps its own clock and records. A historical clock opened before period IDs were introduced retains a null period ID if it already had timing reports.

For a simulated event with a Saika Rule Pack, set `spectatorClock.rulePack` to an object with `file`, `digest` (the SHA-256 of the exact JSON bytes with the `sha256:` prefix), and `stageId`. The stage must have a whole-stage timer matching the enrolled duration. The Node keeps the original Rule Pack with the clock. `clock-run` shows the edition and digest in use.

The observer can file a candidate edition through the timing inbox. Sign a `FILE_EDITION` statement using the timing scope, timestamp, current edition’s `currentDigest`, the submitted `editionDigest` and the original file as base64 `document`. Include the registered `stepId` on profiles that require it. The official signs a separate `REVIEW_EDITION` statement with the same scope and digests, a reason, and a disposition of `APPROVED_FOR_NEXT` or `DECLINED`. Use `solo.mjs clock-editions PROFILE` to see each review. To prepare a separate meet with an approved edition, add `--edition DIGEST` to `next-meet`. This is available once the previous clock has a recorded opening. The original board keeps its adopted period. Each board gets its duration from its own registered edition.

On the same computer, launch Director with `--spectator-clock=/absolute/path/to/node.json` and open the ranking board. The board reads the Node's ledger with read-only access. It shows the countdown, waits for the recorded finish at zero, and displays the confirmed finish after reopening. An unavailable register is marked on the board.

When the personal score recorder cannot write to its ledger, `solo.mjs receipt PROFILE RECEIPT_ID` reports `STORAGE_FAULT`, the original digest and the number of unconfirmed bytes. Keep the original and receipt ID. After storage recovers, use `solo.mjs retry PROFILE RECEIPT_ID` and check the receipt again. A saved receipt keeps its original ID and result.

### Individual time accounting at an exhibition score desk

An office Node can maintain a local score sheet for a simulated exhibition. At registration, add `exhibitionClockSheet` to its configuration with `format` set to `saika.exhibition-score-clock.v1`, the event and cell UUIDs (`eventId` and `cellId`), the optional `roundId`, `openedAt` in UTC with millisecond precision, the positive `durationMs`, and `intervalOriginal` containing the digest of the original timing observation. Each item in `participants` has a `personId` and a `frozen` list of completed half-open intervals in milliseconds from opening. Use an empty list for a participant whose time was uninterrupted. The ledger pins the roster and assigns its own attempt IDs.

Run `node packages/saika-node/src/exhibition-timing.mjs DATABASE` to read all participants’ clocks at the same instant. For a correction, file the interval papers and source documents with the participant’s case. Cite the clock's attempt ID, revision, owner and epoch in the time-relief proposal. After issuance, the appointed official with the `exhibitionClockOwner` grant records application against this ledger and confirms its receipt. The grant identifies the local `nodeId` and `epoch`. The desk deducts frozen or previously compensated portions from an elapsed claim. A separate allowance needs its own documented basis. The case can close once application and service to the required recipients are recorded.
