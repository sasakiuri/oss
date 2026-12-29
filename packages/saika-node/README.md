# Saika Node

Saika Node stores private competition records independently of the desktop windows.
It serves the version 3 API over HTTPS and uses a local SQLite ledger for case receipts,
subsequent submissions, command results and evidence file content.

## Check a distributed publication

An enrolled recipient can check the publication ID of a Director Results Book against its
issuing office. The Node can read the current status from Director's live database on the
same host, including committed changes while Director is open. A saved status notice
supplies the last known state while the office is unreachable.

```sh
node packages/saika-node/src/publication-status.mjs --reader reader.json --publication BOOK_UUID --notice saved-status.json
```

A successful check returns `CONFIRMED` with the edition's status, status revision, current
head and check time. `WITHDRAWN` can be a confirmed status. With `UNCONFIRMED`, the
one-shot command exits with code 1. `lastKnown` contains the earlier notice, and
`lastCheckedAt` gives the last successful check in this session, if any.
Omit `--notice` to start with only the publication ID. Add `--watch` to check again every
five seconds. After an interruption the reader requests the full status from the active
authority. The distributed file can be kept for the historical record.

### Serve the issuing office's Results Book status

On the Director host, use the Node service account and the current Director database.
The Node needs read access to the database and its live SQLite WAL and shared-memory
files. Set the Node's `meetId` to the Director championship ID. After opening the
database with the updated Director, run the following command from the Node distribution:

```sh
node packages/saika-node/src/publication-source.mjs --database /path/to/saika.db --meet CHAMPIONSHIP_UUID
```

Copy the returned `directorPublicationSource` object into the Node configuration and
restart the service in ACTIVE mode. Enroll a `publication-reader` using the office
enrollment procedure below. Give the recipient their client profile and the independently
confirmed server public key fingerprint. The status endpoint returns the edition ID,
status, revision, head and observation time for certified editions of this championship.
Withdrawal records, signatures, other championships and private case files remain restricted.

Registration binds the source to the local file. If it is unavailable or replaced,
recipients see an unconfirmed result until the office verifies the authoritative history,
registers the current file and restarts the Node. Use the Director restore procedure
when replacing a database. Overwriting the contents of a live file in place is unsupported.
A Node in RECOVERY or REPLAY cannot confirm live publication status.

### Display the status of a published Results Book

Use a separate read-only process to display the publication status of one
certified Director Results Book. Register the Director source with
`publication-source.mjs`. Give the display process read access
to that local source and configure a dedicated TLS server certificate, key and
viewer CA. Store the SHA-256 fingerprints of the enrolled viewer certificates
in a JSON array in `viewer-fingerprints.json`.

```json
{
  "host": "127.0.0.1",
  "port": 8444,
  "publicationId": "CERTIFIED_BOOK_UUID",
  "directorPublicationSource": {
    "database": "DIRECTOR_DATABASE",
    "meetId": "CHAMPIONSHIP_UUID",
    "fileIdentity": "REGISTERED_FILE_IDENTITY"
  },
  "cert": "display.pem",
  "key": "display.key",
  "ca": "viewer-ca.pem",
  "viewerFingerprints": "viewer-fingerprints.json"
}
```

```sh
node packages/saika-node/src/book-status-display.mjs display.json
```

For a publication issued by a Node, configure `publicationReader` with the path to its `publication-reader` enrollment file in place of `directorPublicationSource`. The display confirms the edition and current status over the enrolled HTTPS connection.

Open the HTTPS address with an enrolled viewer certificate. All viewers share
one read of the publication register every five seconds. The page shows the
selected edition, its publication status and the current book ID when available.
After an interruption the page labels retained values as last known. It resumes
from its last cursor or requests a new snapshot if the generation changed,
the requested history expired, or the viewer fell behind. Changes to the viewer
list start a new generation. The display rechecks the list before replaying a subscription
and after a remote register lookup. An unreadable or malformed list closes existing
subscriptions and denies new viewers until a valid list is restored. Both the display
configuration and the viewer list require UTF-8 JSON with unique property names.
A subscription must name the view assigned to the viewer certificate exactly once.
Shared viewers receive the public booklet status.

For individual results from a certified Director edition, file a JSON register as
evidence in a case covering the championship or the applicable events. Set its
`format` to `saika-certified-attempts-v1` and include the `championshipId`,
`publicationId` and an `attempts` array. Each row gives the `attemptId`,
`cellId`, `eventId`, `participantId` and `resultId` for one individual result in the
certified edition. In the display configuration, set `certifiedAttemptRegister`
to an object containing the evidence `fileId` and its lowercase `sha256`.
In the viewer list, assign a certificate with
`{"role":"athlete-display","fingerprint256":"<certificate SHA-256>","attemptId":"<registered UUID>"}`.
Each assigned browser subscribes to that attempt and shows its published total
while the selected edition is current. Withdrawal or supersession clears the
total. The registration, edition and certificate assignment are checked on restart.

Lane, Director and Vista can open this page alongside their role window. Install the viewer's
client certificate and private key in the desktop certificate store and trust the display's CA.
Launch the desktop app with `--results-book-display=/path/to/viewer.json`. Set `origin` in that file
to the HTTPS origin of the display and `viewerFingerprint` to the colon-separated SHA-256 fingerprint
of its enrolled client certificate. The desktop uses the system certificate store for mutual TLS.

## Run the service

Keep the live database on a local volume of its Node. On Windows and Linux, startup
checks the resolved database location before opening SQLite or creating a writer lock. Use a separate
local database at each venue and configure venue synchronization to exchange records.
The same location check applies to the live source of a backup and to the destination
of a restore. [SQLite WAL storage requirements](https://sqlite.org/wal.html)

Install the workspace dependencies for a source checkout. For office use, select a
stable Node.js 24 release at or above 24.24.0 with current security fixes. The
workspace development runtime can still listen on the literal addresses `127.0.0.1`
and `::1`. Other addresses and hostnames require the patched runtime before the
service opens the ledger. Run the service under a dedicated operating-system account.
Give only that account access to
the data directory and TLS private key. The service creates a new database in a directory
that already exists. Keep the database and its WAL on local storage. On POSIX systems
use a private data directory (mode 0700).

Supply a server certificate, its private key, the CA for enrolled client certificates and
the operator-managed grants file. Paths in the configuration resolve relative to that
file. The example reserves 1 GiB for blobs and allows one hour to finish each upload.

```json
{
  "host": "127.0.0.1",
  "port": 8443,
  "mode": "ACTIVE",
  "workspaceId": "00000000-0000-4000-8000-000000000001",
  "meetId": "00000000-0000-4000-8000-000000000002",
  "profileId": "00000000-0000-4000-8000-000000000003",
  "database": "data/ledger.sqlite3",
  "ca": "tls/client-ca.pem",
  "cert": "tls/node.pem",
  "key": "tls/node.key",
  "grants": "grants.json",
  "blobQuotaBytes": 1073741824,
  "blobOwnerQuotaBytes": 536870912,
  "archiveQuarantineLimits": { "perVenue": 256, "total": 1024 },
  "uploadLifetimeMs": 3600000
}
```

```sh
npm start --workspace=@sasakiuri/saika-node -- --config /path/to/node.json
```

This command runs the service in the foreground. At startup, the terminal reminds
you to keep the login session open. Signing out can stop the service. Closing a Director
window leaves the independently running Node available to other desks. Enroll each
desk with its own account and certificate against the same Node. Clerks see the
originals filed under their own accounts.

Set `blobOwnerQuotaBytes` below the Node's `blobQuotaBytes` to leave space for other
submitting accounts. Each account's allowance covers reserved uploads and retained bytes.
When omitted, an account can use the Node's full allowance.
`archiveQuarantineLimits` bounds detailed receipts for unreadable archived result maps.
The defaults retain up to 256 such receipts per venue and 1024 across the Node.
At either limit the submitting desk receives HTTP 507 and keeps its original for later
review. Previously retained receipts remain available. Readable imports can still be filed.

For Linux service management, the [systemd unit](./deploy/saika-node.service) runs the
checkout from `/opt/saika` as `saika-node`. With that unit, configure an absolute database
path under `/var/lib/saika-node`, put the verified Node.js release on the service account’s PATH,
and place the node configuration under `/etc/saika-node`. Stop the service with SIGTERM
to drain requests and close the ledger.

A grant binds a workspace, meet, account UUID, client certificate fingerprint, SHA-256
of a bearer token, permission and validity interval. Requests require the corresponding
client certificate and bearer token. The service reads the current grants for every
request. An empty or invalid registry denies access to all desks. Each grant ID and bearer
hash must be unique across active and revoked entries. If validation fails, reconcile the
registry with the enrollment and revocation records before replacing it. The next request
reads the corrected file. The account that enters a receipt and the official who received
the original filing may be different people.

Use UTF-8 JSON for the installation configuration, enrollment requests, grants and local
authority approvals. Each property name must occur once in its object, including names
written with Unicode escapes. Correct the original file if parsing fails. Diagnostics omit
the contents to keep credentials and decisions private.

Use regular files. Installation and access JSON files, including the grants registry,
are limited to 64 MiB each. Local CA bundles, certificates and keys are limited to
1 MiB each. Monitor registry size and retain room for revocations. If an update would
exceed the limit even in compact JSON, enrollment stops before replacing the registry.
Keep the last good copy and reconcile it with the authorization records. Never discard
revocation history to reduce the file size.

### Enroll or revoke an operator

After independently checking the client's certificate fingerprint, identity and authority,
use the local enrollment command. Install OpenSSL in a trusted directory and list that
directory by its absolute path on `PATH`. Empty and relative entries are ignored. On Windows,
use a drive-letter path for OpenSSL and keep `SystemRoot` set to the Windows system directory.
Provision `grants.json` as a private
JSON array (initially `[]`). Supply an issue request with `grantId`, `operatorId`,
`authorizationRef`, `workspaceId`, `meetId`, `principalId`, `permission`,
`certificateFingerprint256`, `validFrom` and `validUntil`. Use UUIDs for identities,
UTC timestamps and the colon-separated SHA-256 fingerprint from the independent check.

```sh
node packages/saika-node/src/enrollment.mjs issue --config node.json --request issue.json --certificate client.pem --token-file new-clerk.token
node packages/saika-node/src/enrollment.mjs revoke --config node.json --request revoke.json
```

The issue command writes the new bearer only to the specified new private file. Transfer
it to the designated client through the operator's credential channel. The revocation
request identifies the grant, operator, authorization basis, workspace and meet. A client
needs separate grants for each permission it uses. A case-clerk grant can include an
independently confirmed `personId`. Receipts and submissions always record the
authenticated account. They record the clerk's person ID only when the grant supplies it.

If enrollment stops before the operator sees a result, use the original request
to inspect the committed grant by ID:

```sh
node packages/saika-node/src/enrollment.mjs status --config node.json --request issue.json
```

`NOT_ISSUED` means that this ID has no committed grant. Repeat the approved
issue request with the same ID and a new token-file path if the first path was
created. For `ACTIVE` or `SCHEDULED`, confirm the returned account, permission
and validity period. Repeat the original issue command with the original token
file to verify it against the saved grant. Keep the original role assignment,
including candidate preparation or an appointment when granted. Omitting either
changes the terms and the Node refuses the request. `REVOKED` and `EXPIRED` identify
credentials that require a new approved grant for future access.

Before opening the records desk, check the local clock against the event time
reference. On the Node, supply the planned closing time in UTC, the grant request
and the public certificate of the enrolled client.

```sh
node packages/saika-node/src/enrollment.mjs check-window --config node.json --request issue.json --certificate client.pem --planned-end "$PLANNED_END_UTC"
```

For a postponed records office, add `--postponement DECISION_ID --timetable FILE`
to the schedule organizer's window check. It hashes the local circular and compares
it with the issued revision, current rule adoption, confirmed notices and applied
office decision in the ledger. It checks the organizer's appointment at the later
of the recorded reopening time and the time of the check, including fractional seconds.
If the decision leaves the reopening time unset, the check reports
`POSTPONED_INTAKE_TIME_UNKNOWN` with a null `appointmentCheckedAt`. Verify the
new opening time before relying on the appointment. The grant and certificate
checks still cover the planned end and the documented 24-hour reserve. Review
the returned issues before relying on this circular for the next shift.

The read-only check uses the local grant and the Node's configured server
certificate and CA. It matches the client fingerprint and checks whether the
grant and both TLS chains cover the period from now until 24 hours after the
planned end. The output includes the grant state, the required UTC cutoff and
any issues. Exit status 0 means the window is covered, 2 means a check failed
and 1 means the command could not perform the check. An early grant expiry
requires a new authorization. For a certificate-window issue, check the
indicated certificate, its purpose and its issuer before renewing it.

When reopening after an interruption, the administrator can include a fresh
`clockReference` in the check request. Set `source` to the independent event
clock or time bulletin and `earliest` and `latest` to the accepted UTC interval
for this reading. The report records these values and the Node's own `checkedAt`.
If the reading falls outside the interval, the command exits with status 2.
Keep the original filing, recheck the time source and verify the appointment
for the particular desk function before resuming it.

An offline records Node uses its own grant registry. Revocation at another office
takes effect here when the local administrator records it. When a revocation
notice arrives, identify the grant by its ID and revoke it on this Node.
Until then its original scope and expiry apply. At expiry the clerk needs a
newly authorized grant. Keep the source filing and check its receipt before
resubmitting a request that expired during the interruption.

For Director's records desk and the receipt-evidence client profiles, record an
independently confirmed `serverPublicKeySha256` alongside the workspace and
meet IDs. Use the 64 lowercase hex digits of SHA-256 over the Node certificate's
DER SubjectPublicKeyInfo. The recovery instructions below show how to compute
this digest from a separately retained certificate. Set the same pin in both
receipt-evidence profiles. The HTTPS client checks the CA, host name and pinned
key before sending the request. After a server key change, confirm the replacement
key with the operator, update the profiles and reconnect.

Director retains the service profile ID returned when a records desk connects.
Subsequent reads and writes for that session include `If-Saika-Profile`. A
different enrolled service returns HTTP 412 (`PROFILE_CHANGED`) before
processing the request. Reconnect and review the receipt at its intended desk.

### Sign the records office closeout

Check the acknowledgement for each destination before signing. A recovered position
can leave no pending events to send while the archived ledger still lacks an
acknowledgement. In this case the closeout still requires review.

After the final paper intake, create an archive and retain its SHA-256 separately.
The records custodian signs the inventory for that particular archive using an
Ed25519 private key. Keep the signed JSON alongside the archive. Give the verifier
the custodian’s public key through an independent channel.

```sh
node packages/saika-node/src/office-closeout.mjs sign --archive ARCHIVE --sha256 LEDGER_SHA256 --key CUSTODIAN_PRIVATE.pem > office-closeout.json
node packages/saika-node/src/office-closeout.mjs verify --archive ARCHIVE --sha256 LEDGER_SHA256 --key CUSTODIAN_PUBLIC.pem --statement office-closeout.json
```

Verification reads the database, checks the retained originals, recalculates the inventory
and checks the signature. The inventory gives case counts by disposition, open and failed
uploads and active evidence holds. Each recorded outgoing destination has a confirmed
position and a pending count at the archived cutoff. A null count, gaps or missing
destination information call for a register review. Document retention and field resource
release are separate responsibilities. Include the field custodian’s record in the handover.

To reconcile the field custodian’s final register, file its JSON and the listed originals
before taking the backup. Supply the digest retained independently by that custodian as
`--field-register sha256:HEX` on both commands. File the register under meet-wide scope.
Use `format: "saika-field-closeout-v1"`, `workspaceId`, `meetId`, and three objects
mapping IDs to their filed document digests. In `runs`, use the run ID and its final
RFC v3 `RunRecord`. In `claims`, use the claim ID and its final `ResourceClaim`.
In `evidence`, use the application evidence IDs cited by the claims and the digests of
the corresponding documents. The signed inventory lists the source and state for each
entry, runs whose reported state differs from `ENDED`, and claims awaiting release or
supporting documents. The field custodian confirms coverage of the register and the
physical facts in the source documents.

For formal meet closure, file the custodian's appointment instrument before taking the
backup. For each outstanding case, use the referral ID from its recorded handover or
file a `FiledMeetDisposition` for its current ID, revision and digest. The latter
identifies the responsible person, remaining work, decision grounds and notification
evidence. A transfer also identifies the next action and the receiving party's
acceptance evidence. The archive must contain each supporting document within the
case scope. The receiving office can file its own acceptance evidence. Use the returned upload ID as the disposition ID. Include each outstanding
case exactly once.

Add `--for-meet --dispositions-file disposition-ids.json` when signing the closeout.
The file contains a JSON array of the disposition IDs, or `[]` if all cases are
resolved. Keep the exact signed file, including its trailing newline. With the
archive, its SHA-256 and the same list, `office-closeout.mjs handovers` prints the
underlying case records. To verify the signature use `verify --for-meet` with the
usual archive, field register, statement and key arguments.

Set `meetCloseout.archiveDirectory`, `statementFile` and `custodianPublicKeyFile`
in the Node configuration, relative to that file. If signing included separately
collected originals, list them in `meetCloseout.originalFiles`. Enroll the appointed
operator as `meet-custodian` for the person, appointment ID and generation. Its
meet-wide appointment must authorize `CloseMeet`. Submit `CloseMeet` targeting the
meet ID with the SHA-256 of the signed file, the upload ID of the authority document
and the disposition IDs. The local authority approval binds the exact command payload,
the authority document in `evidenceRefs`, the independently retained `archiveDigest`
and the field custodian's `fieldRegisterDigest` (both in `sha256:HEX` format).
The returned `meet-closures` resource records the accepted cutoff and custodian.
An unchanged command ID retrieves the same closure after restart. An intervening
filing requires a new archive, signature and approval. Outstanding cases retain
their own dispositions and status.

When moving an office, pass `--original FILE` for each collected electronic
original on both commands. Signing checks that each file matches a verified
upload in the archive. The signature covers the number of distinct contents and
the SHA-256 of their sorted, newline-separated digest strings. At receipt, supply
the collected files again, in any order. Compare them with the transfer order to
confirm the set covers the papers assigned to the receiving office.

### Prepare an offline installation

Populate the npm cache with the repository's `npm ci`. For packaging and verification,
use a stable Node.js 24 release at or above 24.24.0 and the npm version pinned in
the root package manifest. Check both versions inside the checkout. If Volta selects
the development runtime, prefix the npm commands with `volta run --node 24.24.0`
or specify the newer release selected for the venue.
Use a new output directory for each build.

```sh
npm run pack:office --workspace=@sasakiuri/saika-node -- --output ./office-release
```

The command installs production dependencies from the repository lock and npm's offline
cache in a temporary directory. It emits a gzip tar archive and prints its SHA-256.
The archive includes the service, its administrative CLIs, venue synchronization,
runtime libraries and licenses. It also records the build tool versions and source lock
digest in `distribution.json`. Supply the exact Node.js release recorded there for
the destination's operating system and architecture. When applying a security update,
rebuild and verify the archive with the new release and recheck the SQLite build.
The enrollment CLI also uses OpenSSL.

The office service uses the input readers bundled in the distribution. A configuration
that requests external packages in `plugins` is rejected before the ledger opens.
For an extension review, retain the proposed package and its documentation as exhibits
and record the requested use, reason for referral and responsible review office on a case.
Use the approved configuration to resume document intake.

The [Japanese paper intake form](./deploy/paper-intake.html) opens in a browser
without a network connection. Print copies for each receiving desk and enter
its local contact details. Use the handover table for the technical recovery
contact, the appointed official for the ruling and the venue safety contact.
Record who took responsibility, when, and which questions remain open. Keep the
paper number when recording the filing in Director.

An active writer records its operating system, architecture, Node executable and
loaded SQLite build in its ledger. The record includes SQLite's version, source ID,
compile options and executable or shared-library hashes. Reopening with the same
build preserves the observation time. Recovery and replay preserve the writer's record.

Inspect the last recorded writer with the installed administrative CLI. To qualify
it for a deployment, obtain the approved manifest and its SHA-256 through separate
trusted channels. The manifest uses `format: "saika-sqlite-builds-v1"` and a
`builds` array. Each entry contains the approved `runtime` object, `approvedBy`,
and `fixEvidence` with a relative `file` and its `sha256`. Keep the referenced
review of the upstream fix or backport with the manifest.

```sh
node packages/saika-node/src/sqlite-build-check.mjs --database data/ledger.sqlite3
node packages/saika-node/src/sqlite-build-check.mjs --database data/ledger.sqlite3 --manifest approvals/builds.json --sha256 EXPECTED_SHA256
```

The first command reports `MEASURED`. The second reports `APPROVAL_MATCHED`
only after matching one exact build and verifying the referenced evidence bytes.
Retain its JSON output with the approval materials. Older ledgers acquire their
first observation when an updated writer opens them. To check a fresh test
installation during distribution verification, add
`--sqlite-manifest FILE --sqlite-sha256 EXPECTED_SHA256` to the command below.

Verify the archive against the digest obtained from the build through a trusted channel.
The following check requires the build's Node.js release, tar and OpenSSL. It unpacks a private
test installation, files a synthetic case over loopback mTLS, restarts the service, and
checks the saved receipt. The checker removes its temporary credentials and database.

```sh
npm run verify:office --workspace=@sasakiuri/saika-node -- --archive ./office-release/sasakiuri-saika-node-0.5.0.tgz --sha256 EXPECTED_SHA256 --work ./.local/office-install-check
```

On the destination, extract into a new directory. To use the supplied Linux service
unit, stage the contents of the archive's `package/` directory at `/opt/saika`.
On Windows, `tar.exe -xzf ARCHIVE.tgz` creates the same `package` directory.
Run the service from the extracted tree using the absolute path to the local configuration.

```sh
node packages/saika-node/src/main.mjs --config /path/to/node.json
```

### Stage a signed offline update

For an existing office, use the maintained `office-update.mjs` already approved
on the maintenance host. Provision the release authority's code-signing certificate
and its independently confirmed SHA-256 fingerprint in the current node configuration.
The fingerprint is computed over the DER certificate. Relative paths start at the
configuration directory.

```json
{
  "officeUpdateSigner": {
    "certificate": "trust/office-release.pem",
    "certificateSha256": "64 lowercase hexadecimal digits"
  }
}
```

Obtain the reviewed archive digest from the release approval record. The signing
authority supplies a detached binary SHA-256 signature over the exact compressed archive
(equivalent to `openssl dgst -sha256 -sign SIGNING_KEY -out office.sig office.tgz`).
Use a dedicated RSA or EC end-entity certificate with code-signing extended key usage.
Keep the signing key with the issuing authority.

```sh
node packages/saika-node/src/office-update.mjs --config /office/node.json --archive office.tgz --signature office.sig --sha256 APPROVED_SHA256 --output /office/staging/update-01
```

The verifier checks the configured certificate fingerprint and validity against the
host clock, the release digest, and the signature over the same bytes it stages.
After a successful check, `update/office.tgz` appears in the new directory and the
JSON receipt identifies the archive and signer. Use that staged copy for the installation
checks and scheduled service change. If the clock or release authority is in doubt,
keep the current service running while the custodian confirms the approval separately.
Record a signer change in the local configuration only after independent verification.

### Retire an installation for read-only reproduction

When the records owner withdraws an installed build from operational use, stop its active
service. Retain the verified archive, the historical package and runtime, and a record of
the withdrawal. Run the following command from a maintained package on the original
office host. Supply the old configuration so the tool can match the workspace, meet and
recorded active profile before applying the withdrawal.

```sh
node packages/saika-node/src/retire-writer.mjs --config /office/old-active.json --reason "Maintenance decision R-10"
```

Save the JSON receipt. Repeating the same request returns the same retirement time.
The office ledger and its adjacent `.writer-lock.sqlite` file form one retired installation.
Keep them together when storing the original directory. The lock prevents an active
start on that ledger, including from older office builds that require an empty writer
lock. Historical builds that predate the local writer lock require isolation from writable
operational storage. Use a separate read-only service identity and `REPLAY` configuration
for historical access. To move the data to a reproduction host, use `archive.mjs restore`
with the independently retained archive hash. Its recovery hold travels with the restored
ledger. A maintained installation uses its own operational configuration and storage.

### Remove an offline installation

Stop the office service and record who will keep the original filings. With the program
still available, create and verify a ledger archive against its independently retained
digest and receipt copies. Have the records custodian match the workspace and meet IDs,
confirm the archive location, and acknowledge custody of the ledger, evidence and paper
originals. The ledger archive does not include the local configuration, grants or TLS
keys. Agree with the credential custodian where those files will remain.

Remove only the extracted program directory after confirming that all of these records
are stored outside it. If local files are mixed with the program, keep the directory
intact until the custodian has identified and verified those files. With the supplied
Linux service layout the program is in `/opt/saika`, configuration is in
`/etc/saika-node` and the ledger is in `/var/lib/saika-node`. On Windows check the
paths from the configuration used to start the service. A hardware transfer or disposal
of originals requires a separate decision from the responsible owner.

### Confirm coverage of receiving desks

For each scope used at the records office, set `receiptDeskRegisters` in the Node configuration.
Each entry contains the wire `scope` and its independently registered `desks`. Give each desk a
unique `deskId`, `storeEpoch`, `channel` (the name on the office register) and `source`.

| Source  | Position checked by the Node                                                                                                                                                                         |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOCAL` | The original receipt sequence on this Node. Use its `nodeId` and `ownerEpoch`. Each new case or appeal advances the sequence once. Existing originals receive positions when the ledger is upgraded. |
| `VENUE` | Contiguous case-register markers from the specified enrolled incoming peer and epoch. A gap, a hold and a register with no received markers are distinguished.                                       |
| `PAPER` | The position in the independently checked paper register. The signed closure and the verified register file supply the evidence for this position.                                                   |

From the distribution root, use the authority registrar's enrollment:

```sh
node packages/saika-node/src/receipt-coverage-desk.mjs inputs --registrar registrar.json --scope scope.json
node packages/saika-node/src/receipt-coverage-desk.mjs confirm --registrar registrar.json --command confirmation.json
node packages/saika-node/src/receipt-coverage-desk.mjs review --registrar registrar.json --coverage COVERAGE_UUID
```

A local desk can receive filings for several events. During review, `SCOPE_UNCHANGED` means that every receipt after the signed position was checked against its immutable original and belongs outside the signed scope. The review shows both positions. An overlapping or meet-wide filing requires a new confirmation for each affected scope. Remote desks retain their own confirmation requirements.

Use the returned desk IDs, epochs and observed positions to prepare a `ConfirmReceiptCoverage`
command. Its target is the `coverageId`. Hash the canonical wire JSON of the coverage fields
excluding `coverageDigest` with SHA-256 and prefix the hex digest with `sha256:`.
For every desk without a confirmed cut, include the register's channel name in `unknownChannels`.
Include any other receiving channels that still need checking. A cut can record a partial
position alongside the outstanding channel.

In the registrar's exact-payload local approval, include the returned `deskRegisterDigest` and
one `deskAttestations` item per claimed cut. Each item identifies the `deskId`, confirming
`appointmentId`, `personId`, appointment `generation`, UTC `closedAt` and `evidenceRefs` for the
signed closure. The appointment must cover the scope and `ConfirmReceiptCoverage` at the recorded
time. Upload the approval and closure exhibits under the registrar account for that scope.
For a paper register, attach its verified digest as `paperRegisterDigest` and give the
attestation a `paperReceipts` list from the signed reconciliation. Each item gives the original
`sourceReceiptNumber` and the transcribed `caseId`. Use a null case ID for a pending numbered
filing and leave the channel outstanding. If an already transcribed original has no serial,
identify it by its case ID and keep the supporting document. An attested empty list records the
signer's check of the register.

The Node carries pending paper numbers across registrars in the same registered scope. To clear a
paper desk, link each outstanding number for that desk and store epoch to its transcribed case.
Use a signed closure time and register position at least as recent as the ones already recorded.
When replacing a register with outstanding originals, keep its channel outstanding until reconciled.

Keep the returned coverage ID with the office paperwork. Review shows the recorded and observed
positions, outstanding channels, signers, closure references and paper reconciliation counts.
`PAPER_ATTESTED` refers to the dated paper confirmation. Recording another confirmation for the
same scope changes the previous paper review to `CHANGED`. Compare it with the current register.
`ATTESTED_ZERO` means the desk attested a zero cut and the receiving ledger has no remote markers.
File late reports with their original receipt times, then make a new confirmation with a fresh ID.
The earlier coverage remains available. Admissibility and result publication require their own
authorized procedures.

For result preparation, assign the result's unique `scopeId` to the corresponding
`receiptDeskRegisters` entry. The registrar's `inputs` command returns its `scopeDigest`.
Enroll the second terminal with the `candidate-preparer` permission and these two values.
After adding or changing the result scope ID, confirm the updated register.

```sh
node packages/saika-node/src/receipt-coverage-desk.mjs candidate --preparer preparer.json --scope-id RESULT_SCOPE_UUID
node packages/saika-node/src/receipt-coverage-desk.mjs candidate --preparer preparer.json --command create-candidate.json
```

The first command reads the latest receipt confirmation for the assigned scope. The second checks
the `scopeId` and `caseCoverageId` in a prepared `CreateResultCandidate` command against the live
office ledger. Both return a `CASE_COVERAGE` dependency when all registered desks have current
confirmations and all known paper numbers are reconciled. An outstanding check returns its reasons
in `blockers` and exit code 2. For `COVERAGE_CHANGED`, obtain the current confirmation and review the
candidate input again. The check is read-only. Candidate creation, case resolution and publication
approval are separate steps.

## API

Read `GET /api/v3/capabilities` with the caller's credentials to discover the commands
available to that caller. The protocol workspace contains the [OpenAPI contract](../saika-protocol/contracts/v3/openapi.yaml).
The contract also defines operations reserved for later implementation.

- A case clerk can file a receipt, discover their receipts, add a party submission and
  record a documented external decision. A receipt starts as `OPEN` with admissibility
  `UNDECIDED`. A withdrawal request or a report of an external decision remains a
  recorded fact until the competent authority decides its effect.
- An evidence submitter reserves an upload with its size, digest and scope. Send each
  chunk to the returned upload's content path with `Content-Type: application/octet-stream`
  and `Content-Range: bytes START-END/TOTAL`. The maximum chunk size is 1 MiB and the
  maximum file size is 512 MiB. Read the upload resource to resume from its saved offset.
  Complete the upload to verify the bytes and enable owner-scoped retrieval by digest.
- A registrar with a locally verified approval can register draft authority policies and procedure bundles,
  record appointments, end an appointment and confirm a rule manifest for a specific meet.
  Each change requires its own independently verified approval and source evidence.
- Submit commands to `POST /api/v3/commands`. Keep the original command ID and content
  to retry after a lost response. The command result and its effect commit in the same
  transaction. Retrieve a saved result at `GET /api/v3/commands/{id}`.
- `GET /api/v3/resources/{kind}` lists the caller's visible references. Supply the
  returned `next` as `after` for another page. Follow the same-node `href` for details.
  Clerk notes are available through their ledger outcome and its `recordDigest`.

For an authenticated command refused for access, target visibility, or unavailable capability,
the service writes a JSON `COMMAND_REFUSED` entry to standard error. Match the response's
`correlationId` to the entry to identify the principal, workspace, requested target, operation,
command ID and refusal code. The service manager can retain these entries across restarts.

A ledger I/O failure, full disk, or loss of write access returns HTTP 503 with
`STORAGE_FAULT`. If a SQLite storage error prevents startup, the service logs
`STORAGE_FAULT` and the SQLite error. Check the storage volume and the service account's access. Once
storage is available, look up the original command ID or the upload's
`acceptedOffset` before resending the same command or remaining bytes.

### Attach and compare a paper document

A clerk can attach a scan, transcription or other original document to an existing case.
Use two private client enrollment files for the same HTTPS Node, workspace, meet and
person. One uses the case-clerk grant and the other uses the evidence-submitter grant.
Both use the Director enrollment fields `origin`, `workspaceId`, `meetId`, `principalId`,
`caFile`, `certificateFile`, `keyFile` and `bearerTokenFile`. Resolve credential paths
relative to their enrollment file.

Prepare a v3 `RecordPartySubmission` command. Use the existing case ID for `targetId`
and `payload.caseId`, and enter the case revision you reviewed. Set `submissionKind` to
`EVIDENCE`. Identify the submitting party, describe the origin in `text`, and supply the
receipt time evidence in `received`. For a scan, copy the paper reference, collector,
collection time, page, side, orientation, storage location and known handovers into
`text`. Identify both parties and the time of each handover. Record any unknown details
as unknown. The receipt desk displays this statement with the evidence entry.
Include one `DOCUMENT` in `evidenceRefs` with the
`sha256:`-prefixed SHA-256 of the exact source file. Keep the command file private.

An adopted authority policy can require a record of each party's opportunity to be
heard. Set the hearing clause in `partyHearingRule.ruleRef`, select the required
parties in `parties` (`REPORTER`, `REPRESENTATIVE` or `PARTY_SUBMITTERS`) and list
the permitted `modes` (`ORAL` or `WRITTEN`). Set `allowExpressDecline` according to
the adopted procedure. Omit this rule for procedures without this requirement.

Use the same document submission command below to attach the minutes or written
response. Set `submissionKind` to `RESPONSE` and identify the party in `partyId`.
In `hearing`, supply the full adopted `ruleRef`, the UTC time `heldAt`, the
`mode`, the `informationDisclosed` and the `opportunityGiven`. Record the response
in `text` and its `disposition` as `RESPONDED` or `EXPRESSLY_DECLINED`. For each
entry in `accessRefusals`, record the `material`, `reason`, `authorizedByPersonId`
and governing `ruleRef`. Use an empty list if access was not refused. A clerk
can file an ordinary response at any time while the case is open.

Include every filing when freezing the case. For each required party, the
official reviews the latest hearing record under the adopted clause against its
original document. The draft and issuance checks require the record to cover
the adopted mode and any express decline. For a verified external ruling the
hearing must have occurred by the earliest evidenced decision time. The
recorded authority and the authenticity of the minutes remain for the official
to establish from the originals.

For a witness account of an external decision, prepare a
`RecordExternalDecisionEvidence` command for the same case instead. Set
`documentDigest` to the digest of the witness's document. Record the people
reported to have decided, the claimed time and its basis, and a summary in
`claimedDeciders`, `claimedDecisionTime` and `summary`. Use a separate document
and command for each witness account. The clerk can read both accounts in
Director's case history while their authenticity is under review.

To adopt a paper or oral ruling on an admitted office case, freeze the case record
with all witness accounts and submissions. Keep conflicting accounts in the cut.
An assigned `procedure-official` with a current `VerifyExternalDecision`
appointment reviews the original, its authenticity, the deciding members, any
required consultations, the adopted rules, the affected case and prior service.
Use someone independent of the source recorder and the historical decision makers.
Leave the accounts on file if the evidence cannot establish the ruling.

Submit `VerifyExternalDecision` against the case ID with the selected entry's
`externalRecordId`, a new `proposedDecisionId`, and the historical
`authorityPolicyId`. The `proposal` must identify the frozen record, the
historical rule manifest and policy, the reasons for accepting the selected
account, and the office effect. Upload the supporting documents under the
reviewer's principal and include their references in `historicalAppointmentEvidence`
and `authenticityEvidence`.

The local approval binds the exact payload digest and names the reviewer as
`verifiedByPersonId`. In its `externalDecisionReview`, record the following.

- Identify the source recorder and the reviewer's active appointment in
  `sourceRecorderPersonId` and `verifierAppointment`. Each appointment reference
  contains an `appointmentId` and its `generation`.
- Give the historical `policyRevision`, the supporting `applicableRuleEvidenceRefs`,
  and the evidenced interval from `decisionFrom` through `decisionThrough`.
  All deciding and consulted appointments must cover the whole interval. Put them
  in `decidingAppointments` and `consultedAppointments`. Preserve an unknown
  original decision time as null.
- Include every external account from the cut in `reviewedExternalRecordIds`.
  Set `noticeStatus` to `DOCUMENTED` with `noticeEvidenceRefs` for earlier
  service, or to `NOT_DOCUMENTED` when the available material does not establish service.

On acceptance, open the returned decision and its
`/api/v3/resources/external-verifications/{externalVerificationId}` record.
The decision preserves the historical deciders and the reported time. The
verification identifies the current reviewer and the source documents. Record
application and service through the usual commands. For an unknown decision
time, service can be recorded from the end of the verified decision interval.

For a written eligibility or classification notice, file it under the matching
case route. Copy the issuing body, notice reference, subject and effective date
from the notice into the summary. Use the issue time for `claimedDecisionTime`.
If the notice names only an organization, file it as a party evidence submission
and identify the organization in the submission text. Retain any dates marked
as unknown. The designated authority determines what the notice means for the
case. In a classification referral, the local hearing can refer the matter to the specialist. A local manual outcome cannot assign a class. Preserve the external determination and keep medical details out of the case summary.

For a translation, file each revision as a separate party submission. Keep the
source and target languages, translator, revision, confirmation and original digest
with the translated text. The original can be a verified document covering the
case, the original filing payload or canonical receipt, or a native entry from
the same case. Director shows each native entry's digest in the case history.
The clerk can receive a translation while the original is missing. Freezing
the evidence then requires the original and all filed translations. The assigned
official's case view identifies the latest correction outside the issued decision's
evidence, including corrections received after service.

To file a ruling from an older Director database, use a closed standalone
copy and its independently recorded SHA-256. Select the original case and
ruling entry. The destination directory must be new.

```sh
node packages/saika-node/src/archive.mjs export-legacy-ruling old.sqlite CASE_ID ENTRY_ID new-folder --sha256 DIGEST
```

File `new-folder/report/ruling.json` as a party evidence submission. It preserves
the old database digest, schema version, identifiers, ruling text and recorded
official's name. The party on the submission identifies the person providing
the exhibit. To check it later, export the same entry again and compare the
resulting file with the entry on the current case.

```sh
node packages/saika-node/src/receipt-evidence.mjs submit --clerk clerk.json --submitter evidence.json --file paper-scan.pdf --command filing.json
node packages/saika-node/src/receipt-evidence.mjs compare --clerk clerk.json --submitter evidence.json --file returned-scan.pdf --case CASE_UUID --entry ENTRY_UUID
node packages/saika-node/src/receipt-evidence.mjs compare --clerk clerk.json --submitter evidence.json --file returned-scan.pdf --case CASE_UUID --intake-document sha256:DIGEST
```

Submission returns the case ID, ledger entry ID and verified document digest. An
interrupted upload resumes when you repeat the same command. If the case revision
changed, review its latest history before submitting a new command. Verified original
bytes remain available while the clerk reviews the conflict. Comparison reads the case,
entry and original bytes using the current grants. Its exit status is 0 for identical
bytes, 2 for different bytes and 1 for an error. A digest comparison establishes byte
identity. For an attachment listed on the original receipt, select its digest with
`--intake-document`. The command reads revision 1 and verifies the stored bytes for
that case before comparing the local file. The clerk records the source and physical custody separately.

To compare when the same clerk's two case receipts were recorded, specify their
IDs in filing order and the allowed UTC drift in milliseconds.

```sh
node packages/saika-node/src/receipt-evidence.mjs clock-interval --clerk clerk.json --from-case FIRST_CASE_UUID --to-case SECOND_CASE_UUID --max-drift-ms TOLERANCE_MS
```

The report includes the original UTC readings and sequence numbers. Within one
service process, it compares the monotonic samples with UTC for each intervening
filing on that ledger for the same meet, including filings by other clerks. The
report identifies only the two filings selected by their clerk. Exit status 0
reports lower and upper elapsed bounds in nanoseconds. Exit status 2 withholds the interval after a restart, a
clock discrepancy, missing timing evidence or reversed filing order. Exit status
1 indicates a command or service error. The readings describe recording at the
office. Use the original notice and service receipts to determine a party's deadline.

When another venue delivers a results file on removable media, use the same
commands to file and compare the unopened file. In the party evidence submission,
record the delivering person, venue, reported edition, receipt time and checks
of origin and signature. Keep a separate entry for each edition, including
older editions that arrive later. The case history shows the documents pending
review. Filing a reference document leaves the official results untouched.

If a certificate expires during submission, keep the original document and command
file. For an expired desk client certificate, have the administrator renew it,
revoke the old grant and enroll the replacement for the same account, workspace,
meet and permission. Update the affected client profile. If the Node certificate
or its issuing certificate expired, the Node administrator renews the server
credentials. Retry with the same files while the command and upload are still
valid. The client reads the accepted offset before sending the remaining bytes.

### Receive results from registered venues

Set `venueResultRegisters` on the meet Node. Each register contains the result `scopeId`, wire
`scope`, `ruleDependencies` (the expected `RULE` manifest and applicable `ENGINE` dependencies)
and a `venues` array. Give each venue its `venueId`, registered `sourceEpoch` and scheduled
`entryIds`. Assign each entry to one venue within a result scope. Keep the scope ID with its
original scope. Use `receiptScopeKey(scope)` from `src/procedure-validation.mjs` for the
enrollment's `scopeDigest`. It is also returned by the receipt desk's `inputs` for the same scope.

Give the venue official a `venue-result-submitter` grant with `scopeId`, `scopeDigest`, `venueId`,
`sourceEpoch`, `personId`, `appointmentId` and `appointmentGeneration`. The current appointment
must cover the scope and `SubmitVenueResult`. Issue an `evidence-submitter` grant for the same
principal to upload the originals. The meet office uses a `candidate-preparer` enrollment for the
scope to see all its venues. Run the following from the distribution root:

```sh
node packages/saika-node/src/venue-results-desk.mjs status --enrollment venue.json --scope-id RESULT_SCOPE_UUID
node packages/saika-node/src/venue-results-desk.mjs attach --enrollment evidence.json --scope scope.json --command submission.json --file results.json
node packages/saika-node/src/venue-results-desk.mjs submit --enrollment venue.json --command submission.json
node packages/saika-node/src/venue-results-desk.mjs status --enrollment meet.json --scope-id RESULT_SCOPE_UUID
node packages/saika-node/src/venue-results-desk.mjs candidate-sources --enrollment meet.json --command create-candidate.json
```

The meet office can use `candidate-sources` to check the scope, purpose and receipt confirmation in a
prepared `CreateResultCandidate` command. Each expected RULE names a current adopted manifest ID,
revision and digest. The expected ENGINE digests must match those manifests' calculation bundles.
The Node resolves the publication clauses adopted for the requested purpose. The response names
the qualifying immutable venue submissions in `inputSubmissionIds`. The `sources` rows retain
the original references and reasons for withholding a venue. An unavailable procedure or receipt
confirmation withholds every submission. Keep the returned `cutDigest` with the review.
Candidate rendering, case decisions, approval and publication are separate operations.

To prepare a printable information sheet of completed venue submissions, enroll the preparer with
the scope and `prepareCandidates: true`. Include the operator’s `personId` when known. The job
retains the enrolled principal and person. The existing scope-only enrollment can inspect venue inputs. Adopt a `LIVE_INFORMATION` publication policy for the meet.

```sh
node packages/saika-node/src/result-candidate-desk.mjs input --enrollment meet.json --command candidate.json
node packages/saika-node/src/result-candidate-desk.mjs create --enrollment meet.json --command candidate.json
node packages/saika-node/src/result-candidate-desk.mjs review --enrollment meet.json --job JOB_UUID
node packages/saika-node/src/result-candidate-desk.mjs export --enrollment meet.json --candidate CANDIDATE_UUID --output venue-results.html
```

Candidate creation checks free space on the ledger volume and available SQLite pages.
The renderer checks again before writing each document chunk. If the remaining capacity
would be 512 MiB or less, the service returns `REPORT_STORAGE_CRITICAL`. Generating a
new officials' report uses the same check. Original filings can still be submitted.
If their storage fails, verify the receipt after recovery. A failed rendering job keeps
its reserved edition. After restoring capacity, request a new candidate and planned publication ID.
If the ledger cannot save a job's failure, the service logs `STORAGE_FAULT` with the job ID
and SQLite error. After recovery, look up that ID with `queue` to check the last saved state
and revision before cancelling the job.

Use a new candidate ID as the command target and a new `plannedPublicationId`. Review the input,
then copy its `dependencyRevision` to `expectedDependencyRevision` before sending the command.
The acknowledgement identifies the job, reserved publication ID and edition. Check the job until
it reaches `SUCCEEDED`, then export to a new filename. The sheet contains venue-reported values,
withheld venues and the counts of unresolved cases and pending decision applications. A correction
requires a new candidate. Earlier candidate documents remain available by their original IDs.

To cancel, pass `cancel --enrollment meet.json --command cancel.json` to the same desk. Set both the
target and `jobId` to the job ID, and use the `jobRevision` from `review` as `expectedJobRevision`.
After a revision conflict, read the job again. A completed job retains its document. Cancelled and
failed jobs retain their reservations. An ACTIVE restart resumes interrupted rendering from the
saved venue editions.

For an individual qualification `FINAL_RESULTS` candidate based on adjudicated venue records,
adopt a `MANUAL_ADJUDICATED` manifest and a final publication procedure covering the result scope.
The calculation bundle is a UTF-8 `QualificationRankingPolicy` uploaded as
`application/vnd.saika.qualification-ranking-policy+json`. Its exact file digest must be the
manifest's `calculationBundleDigest` and the venue register's ENGINE digest. Set `form` to
`ADJUDICATED_INDIVIDUAL_QUALIFICATION_V1`, name the register's `scopeId` and the adopted
clause in `ruleRef`. Within equal totals, specify the applicable `tieBreaks` in priority order
(`INNER_TENS`, `REVERSE_SERIES_X10`, or an empty array). Include the expected `seriesCount`
for series countback, otherwise set it to null. Set `completeTie` to `SHARED_RANK` or
`REQUIRE_DECISION` according to the adopted clause. Use this capability only when its criteria
express the applicable ranking procedure in full.

Attach the reviewed original to the venue submission and put its digest in each applicable
`qualification.sourceDigest`. A `RANKED` record has `totalX10`, `innerTens` and `seriesTotalsX10`
in original series order. Scores are integer tenths. Use null for unavailable tie evidence.
`DNS`, `DNF`, `DSQ` and `UNINTERPRETED` carry the source digest and status only.
Corrections require a new result version ID. Prepare and export with the same commands above.
All expected entries and venues must reconcile. Job review identifies the entry when a technical
interpretation, comparison value or tie decision is outstanding. The saved candidate contains
its policy or policy digest and links to the underlying submissions.

To review a correction, select its submission and entry:

```sh
node packages/saika-node/src/venue-results-desk.mjs compare-entry --enrollment venue.json --submission SUBMISSION_UUID --entry ENTRY_UUID
```

A meet office can register the filed timetable in `venueResultRegisters[].attemptTimetable` using its schedule case ID (`caseId`) and original JSON digest (`documentDigest`). Each scheduled slot for a registered entry identifies the person, event, entry, attempt and its UTC start and end. Include the round or cell when the result register is restricted to one. Result sheets for this register must give the matching `attemptId` for each `entryId`. The entry comparison shows the timetable revision and original slot associated with that result version. A filed schedule revision can change the times. Historical result versions retain their original slots.

For a completed venue file, upload its original bytes and entry mapping with `venue-results-desk.mjs attach-source`, then use `import-source` under the venue's `ImportManualEvidence` appointment. The reviewed command binds the original and mapping digests. Identify a recovered electronic original as `OFFLINE_MEDIA` and a paper copy as `PAPER`. The mapping uses a `VenueResultSheet` for the current or succeeding edition. Each receipt covers the entries referring to that original. The upload and venue enrollments belong to the same principal. Use `input-status --job IMPORT_UUID` to retrieve the source references, recorder, matching filed submission and interpretation. The scope remains on hold while any input needs reconciliation. A later authenticated filing resolves the matching entries. The appointed importer can withdraw their own incorrect mapping with `CancelJob` and a recorded reason after another official filing addresses the same original for all its affected entries.

For an unassigned return in a shared newline-delimited archive, attach the original archive and the complete unassigned `EXTERNAL_RESULT` record. Its workspace, venue and source generation must match the appointed submitter. Every result register using that source generation appears in the receipt's `unassignedSource.candidateScopeIds`. To assign the record, submit a fresh mapped import in the identified scope. Attach the same original, the corrected sheet and an `ArchivedScopeAssignment` document. Include the document as a `DOCUMENT` evidence reference and set `scopeReview.inputId` and `scopeReview.documentDigest`. The appointment must cover all affected registers. The original receipt links the review to the new input, which stays pending until the filed result agrees with the corrected sheet.

If `import-source` rejects a document map with `INVALID_ARCHIVE_RESULT_MAP`, read
`input-status --job IMPORT_ID` using the same venue enrollment. A failed import
records the original and map digests, the receiving official and the reason for
quarantine. File a corrected map under a new import ID. The reader accepts up to
256 KiB of JSON with at most 32 nesting levels. It runs outside the filing thread,
with one active reader per Node, a five-second deadline and a 64 MiB old-generation
heap limit. Three other venues can wait in arrival order. Each enrolled venue
can have one document in progress or waiting. If either limit is reached the
reader returns `ARCHIVE_READER_BUSY`. Retry the same command when capacity
becomes available. Ordinary case filing remains available.

When paper and recovered electronic records cover the same entries, retain each original and its own mapping. The appointed importer can withdraw a pending duplicate with `withdraw-input`. In the `CancelJob` payload, give the comparison reason and set `duplicateOf.inputId` to the other intake job, `submissionId` to its current official filing, and `sourceDigest` to the other original's SHA-256. The office checks the source kinds, registered entries, status, reported values, totals, inner tens and series against both filings. Read the returned withdrawal and its paired source reference. Each unresolved discrepancy keeps its own review open.

For a reissued electronic original, import both editions and retain their separate receipts. When the revised edition is pending, check the registered entries and their results against the current official filing. To confirm that the results match, use `import-source` with a fresh command ID, the pending import's target ID and the same input payload. Add `equivalenceReview.reason` and set `equivalenceReview.reference` to the earlier edition's `inputId`, current `submissionId` and `sourceDigest`. The office compares every mapped entry in both editions with the filing. A match records `SAME_MEANING` and the reviewer's receipt. Differences remain pending for review.

An archive delivery can certify the identities of the rows in a closed-event document. Each delivery office signs an `ArchivedSourceIndex` using the Ed25519 key registered for its Node ID and epoch in `venueRecordExchange.owners`. Its document identifies the workspace, meet, filing venue, delivery, original installation and generation, semantic edition, original file digest and each natural key with its revision digest. Each row cites the byte offset, length and SHA-256 digest of its excerpt. The receiving office reads those ranges from the original before filing the index. The signature uses standard Base64 over the Ed25519 signature of the canonical wire JSON for `{ "domain": "saika.archived-results.v1/ArchivedSourceIndex", "value": document }`.

Include the index digest as a `DOCUMENT` in the import command's evidence references and upload it with `venue-results-desk.mjs attach-source-index --enrollment FILE --scope FILE --command FILE --file INDEX`. File each original with its own index. Review the second delivery against the first using the existing electronic equivalence request. The receipt's `sourceRecordComparison` lists both routes and the original record digest for every matching row. A partial overlap leaves the import pending. A different installation, generation or semantic edition yields zero matching rows. The office also checks the current filed results before it can close the import as equivalent.

The desk follows the recorded predecessor and shows both receipts, result versions and changed
values. Each receipt identifies the confirming official and their appointment. For a paper
transcription, compare the entry's source digest with the original sheet or written correction.
An entry missing from an edition has a null result. A first edition has no previous filing.
The venue submitter can read their assigned venue and source epoch. A meet candidate preparer
can review editions across the venue assignments in their result scope.

#### Approve and certify an individual qualification result

Before preparing a candidate for enrolled meet readers, include `resultRelease` in the adopted
`FINAL_RESULTS` publication procedure. Set `audience` to `ENROLLED_MEET_READERS` and `profile`
to `club` (one reviewer) or `audited` (two distinct people with distinct accounts). Keep the
required competition roles in `requiredOfficialRoles`. Existing procedures without a release
policy support preparation. A release candidate seals the reader-visible content and document,
including its planned edition and status address. The reservation retains the preparer's identity.

Enroll each `result-reviewer` with `personId`, `scopeId` and `scopeDigest`. If the reviewer grant
is tied to an appointment, include both `appointmentId` and `appointmentGeneration` and authorize
`ApproveCandidate` on that appointment. A `result-publisher` requires both appointment fields
and `CertifyFinalResults` on the appointment. One person can review and publish under the club
policy. Use an evidence-submitter enrollment under the publisher's principal for the originals.

```sh
node packages/saika-node/src/result-candidate-desk.mjs inspect --enrollment reviewer.json --candidate CANDIDATE_UUID
node packages/saika-node/src/result-candidate-desk.mjs export --enrollment reviewer.json --candidate CANDIDATE_UUID --output reviewed.html
node packages/saika-node/src/result-candidate-desk.mjs approve --enrollment reviewer.json --command approval.json
node packages/saika-node/src/result-candidate-desk.mjs attach --enrollment evidence.json --command certification.json --scope scope.json --statement statement.json --file signed-original.pdf
node packages/saika-node/src/result-candidate-desk.mjs attach --enrollment evidence.json --command certification.json --scope scope.json --statement statement.json --file statement.json
node packages/saika-node/src/result-candidate-desk.mjs certify --enrollment publisher.json --command certification.json
node packages/saika-node/src/result-candidate-desk.mjs published-export --enrollment reader.json --publication PUBLICATION_UUID --output issued.html
```

Use a fresh approval ID as the target of `ApproveCandidate`. Copy `candidateId` and
`candidateDigest` from the inspected content. For `CertifyFinalResults`, target the reserved
`plannedPublicationId`, include the frozen publication revision and receipt coverage ID, and
choose an upload UUID for `authorityEvidenceId`. The `FinalResultAuthorityStatement` names the
scope, candidate and digest. Its `verifierAttestations` identify the officials, their appointment
generations and the digests of their supporting originals. Attach each original and the statement.
The local authority approval for the publisher must pin the exact certification payload, the
statement file's digest in `evidenceRefs` and the verified attestations. Each required role needs
a current scoped appointment authorized to certify. Keep private originals with the authority.

The certification receipt identifies the approvals used and the new publication revision.
If a grant is revoked or a bound appointment ends before certification, obtain current approvals.
A changed venue submission, case record or superseding receipt confirmation or rule basis can
put the issued edition into `REVIEW_REQUIRED`. Check its status before using a distributed copy.
The public endpoints for enrolled readers serve the frozen content and document by publication
ID. A subsequent edition supersedes the old edition and preserves its original bytes.

#### Issue a preliminary qualification result

Adopt a separate publication policy with purpose `PRELIMINARY_RESULTS` for the registered
scope. Its `resultRelease` names the review profile and audience. `allowAnnotatedUnresolvedProtests`
allows pending score and general protests to be noted on the bulletin. Each unresolved case
reported by a venue must match an open protest in the scope of the office register.
Other unresolved matters and missing or uninterpreted results require review. When
`requireAllRelatedDecisionEffectsApplied` is set, required decision applications must be complete.
The current candidate covers all entries in the registered scope.

Reserve a new preliminary candidate after confirming coverage at the receiving desks. Review
the document and approve its digest. The publisher and confirming officials need current
appointments authorizing `IssuePreliminaryResults`. The command targets the reserved publication
ID and references the verified authority statement and originals attached with `attach`.

```sh
node packages/saika-node/src/result-candidate-desk.mjs issue --enrollment publisher.json --command preliminary.json
```

The `preliminary-issues` resource retains the issuance receipt. The document identifies itself
as preliminary and discloses pending protest or application status without revealing the private
filing.

If the adopted procedure starts a filing window at official posting, keep the issued bulletin while
the designated display is offline. Confirm that the exact exported edition was posted at an approved
location. Retain the location, receiving desk and actual time in the original posting evidence.
Record an `OFFICIAL_POSTING` notice for that preliminary publication. Use the exported artifact digest,
the approved channel, the applicable deadline policy ID and the posting officer's appointment.
Attach the evidence using the posting officer's evidence-submitter enrollment, then submit the notice
using their result-publisher enrollment:

```sh
node packages/saika-node/src/result-candidate-desk.mjs attach-posting --enrollment evidence.json --scope scope.json --command posting.json --file posting-proof.pdf
node packages/saika-node/src/result-candidate-desk.mjs post --enrollment publisher.json --command posting.json
```

A scope with multiple official posting clocks can designate its preliminary edition's
`postingNoticePolicyId`. The notice receipt identifies the signer, appointment generation, policy
and deadline. Final certification checks the posted edition's original submissions and the filing
window. A clock with unresolved timing uncertainty or an official-review boundary requires review.
Replaying the notice preserves its original receipt and deadline.

For each edition, retain a UTF-8 `VenueResultSheet` JSON file with media type
`application/vnd.saika.venue-results+json`. The sheet names `workspaceId`, `meetId`, `scopeId`,
`venueId`, `sourceEpoch`, `submissionId`, and the current `registerDigest` returned by
`status`. Start `sourceRevision` at `"1"` and `previousSubmissionId` at null. A correction uses
the current submission ID as its parent and increments the venue revision. A newly enrolled
epoch also names the previous head and starts at `"1"`. Each item of `entries` records the
scheduled `entryId`, immutable `resultRevisionId` and the venue's `reportedResult` text. An
explicit result such as DNS is preserved. Omit entries for which no result arrived. For a sheet
over 256 KiB, split entries across files with the same edition header.

For a venue receiving published ODF 2024 individual points, set the venue's
`externalResultSource` to an `OfficialResultExportProfile`. Set `format` to
`ODF_2024_OFFICIAL_POINTS` and register the issuer's `competitionCode`, `documentCode`,
`source`, `feedFlag` (P for production or T for test), and the complete list of
`competitors` with their external `code` and scheduled `entryId`. Use a new
`sourceEpoch` to change the registered identity. To watch a file using a copy of this profile:

```sh
node packages/saika-node/src/official-result-export.mjs --profile source.json --file result.xml --watch
```

The reader displays `WAITING` with a reason while the file is incomplete and `READY`
when it contains a complete official edition. Attach the UTF-8 XML as `application/xml`
with the venue sheet. The server checks the original bytes against the register and each
reported total. This profile accepts individual numerical totals only, up to 256 KiB per
document. An accepted receipt identifies the external version and document digest. Empty,
incomplete and conflicting submissions retain the previous accepted edition.

Use the submission ID as the command target. In `SubmitVenueResult`, set `expectedMeetRevision`
from `status` and supply the manifest's meet and venue IDs, full scheduled `entryIds`, received
`resultRevisionIds`, dependency vector and `unresolvedCaseIds`. List each sheet and supporting
original in `artifactRefs` with its actual SHA-256 digest, byte size, media type and renderer
digest. Run `attach` for each original. `submit` returns a receipt with the venue revision, meet
revision, confirming official, manifest digest and artifact references. If another venue advanced
the meet revision first, review the current register and resubmit with a fresh command ID and the
current meet revision. Preserve the venue's original sheet and predecessor.

The meet view shows every scheduled entry with its submitted value or missing status.
`AWAITING_SUBMISSION` identifies an outstanding venue and `MISSING_ENTRY` identifies a missing
entry in a received edition. `REGISTER_CHANGED` calls for a fresh venue submission.
`ruleStatus: REVIEW_REQUIRED` retains differing rule or engine editions for review. This
register reports the source values. Ranking and publication require the applicable result
and approval procedures.

### Record case fees during a payment outage

For office filings, `occurredAt`, `recordedAt` and `synchronizedAt` are UTC.
To retain a source clock, include the corresponding optional `occurredSource`,
`recordedSource` or `synchronizedSource` with its local wall time, time zone
and numeric offset. For example, `2026-11-01T01:30` in `America/New_York`
with offset `-04:00` corresponds to `05:30Z`. The same wall time with
`-05:00` corresponds to `06:30Z`. Intake verifies the zone and instant, including on new external decision evidence and technical meeting minutes.
Archived records retain the supplied offset when viewed in another locale.

The clerk files the original protest or appeal and gives the party its receipt number
even if the payment terminal is unavailable. The cashier records each liability,
payment, refund, retention or authorized waiver separately. The official responsible
for admissibility can review the filing while a fee remains outstanding.

Enroll the cashier with permission `cashier`, their `personId`, assigned `caseIds`,
`appointmentId` and `appointmentGeneration`. The current appointment must cover
the case and authorize `RecordFeeMovement`. Upload the supporting document using
an evidence-submitter grant for the same principal and scope covering the case. Submit `RecordFeeMovement` to the
case ID with a unique `movementId`, the same `caseId`, `policyId`, `kind`, `currency`,
the amount as a decimal string in minor units, and the document in `receiptEvidence`.
Reuse the same command and movement ID when retrying after a lost response.

The adopted procedure bundle supplies the matching `feePolicies` entry. It specifies
the case kind, scope, currency, clauses and any fixed `liabilityMinorUnits`. For an
individual assessment, the operator must verify the exact amount and source decision
in an approval for the command payload. A waiver also requires adopted
`waiverRuleRefs` and an approval specific to the waiver. Use the approval fields
described under “Register an appointment or draft procedure bundle” with the
cashier as the principal. Payments record money received. Refunds and retentions
can only allocate previously received funds. The register preserves the edition
used for each case and currency. An appeal uses the fee policy of the decision
under appeal.

List the assigned case's records at `GET /api/v3/resources/fee-movements?caseId={caseId}`.
Open each returned link to check the amount, supporting evidence, recorder and rule
edition. The same reads are available on a restored ledger.

When several adopted schedules cover the same case and currency, the cashier
gets `FEE_POLICY_CONFLICT`. Intake and fees in unaffected currencies stay
available. Send the affected schedule IDs to the official appointed to resolve
fee conflicts.

To register the decision, include a `FeeConflictResolution` in the procedure
bundle's `feeConflictResolutions`. Record the scope, the digests of all competing
schedules, the selected policy ID, the adopted authorizing clause, the reasons,
the decision time and the signed minutes or external decision. Identify the
decision maker's appointment, generation and person. The appointment must cover
the scope and authorize `ResolveFeePolicyConflict` at the recorded time.
The manifest verifier compares the decision with the signed source and includes
its evidence reference and the reviewed resolution's canonical digest
(`feeResolutionDigests`) in the local verifier attestation for `ConfirmRuleManifest`.
A verified edition can reuse the same resolution ID for identical terms.

Retry the assessment as a new command under the selected schedule. The movement
identifies the resolution and the exact edition that governed it. Later movements
on that case and currency use its recorded edition. A conflict spanning multiple
active manifests needs the applicable edition to be established first.

### Preserve an upload for a case

Enroll the custodian with permission `evidence-custodian`, their `personId`, assigned
`caseIds`, `appointmentId` and `appointmentGeneration`. The current appointment must
cover the case and authorize the requested operation. To place a hold, submit
`HoldEvidence` with a new `holdId` as the command target, the `caseId`, a reason and
the upload IDs in `evidenceIds`. All uploads must belong to the submitting account
and cover the case. Read the record at `GET /api/v3/resources/evidence-holds/{id}`.

When a party requests deletion of a copy, the clerk records the request as a
`RecordPartySubmission` statement, including the use and copy concerned. The
custodian can list that case's active and released holds at
`GET /api/v3/resources/evidence-holds?caseId={caseId}`. Match the listed evidence
IDs and reasons to the request. A matter routed for external review can be referred
to the named office under the adopted policy. Filing or referring the request leaves
the private original and each hold in place pending a documented decision.

If an unfinished upload expires under a hold, its status becomes `CANCELLED`.
`retainedByHold: true` identifies the retained bytes. Read `acceptedOffset` for the
number received and `expectedSize` for the number declared. An assigned custodian
can inspect the retained bytes at `GET /api/v3/resources/evidence-holds/{id}/uploads/{uploadId}/received`.
The response identifies the transfer state in `Saika-Upload-State` and the declaration
in `Saika-Expected-Size` and `Saika-Expected-Digest`. The same route is available on
a restored ledger. The retained bytes count against the quota.
A new reservation that would exceed it returns HTTP 413 with `BLOB_QUOTA_EXCEEDED`.

When a document differs from the declared original, record the affected case,
upload IDs and the discrepancy in a hold. Use the custodian's enrolled client
profile to compare the retained bytes with the declaration.

```sh
node packages/saika-node/src/receipt-evidence.mjs inspect-hold --custodian custodian.json --case CASE_UUID --hold HOLD_UUID --upload UPLOAD_UUID
```

The JSON report gives the byte count and SHA-256 for both the declaration and the
received data. Exit status 0 indicates a `VERIFIED` transfer, 2 indicates an
unfinished, expired or quarantined transfer, and 1 indicates that the inspection
could not be completed. Record any question about the signer or source separately
in the case. A quarantined upload retains its state after release.

If part of a document cannot be recovered, save the inspection JSON in a private
file. The clerk can file that report with `receipt-evidence.mjs submit` as a
`DOCUMENT` on the same case. Use the SHA-256 of the report file as the document
digest and identify the missing material and its source in the submission text.
Include the submission in the frozen case record. The appointed reviewer records
what the fragment can establish and the reason for admitting or excluding it.
Serving the decision leaves the original upload and its received length intact.

To release a hold, submit `ReleaseEvidenceHold` with the same target and `holdId`,
`expectedHoldRevision: "1"`, the deciding authority's `authorityDecisionId` and a reason.
The local operator must verify that decision and the clearance of retention obligations
and pending proceedings. In the exact-payload approval, include the same
`authorityDecisionId`, the decision's `evidenceRefs`, `clearanceEvidenceRefs`,
`retentionCleared: true` and `proceedingsCleared: true`. The referenced documents must
already be verified uploads of the releasing account covering the case.
The record retains both the placement and the release. Normal expiry cleanup can
reclaim the unfinished upload after its last hold is released. Verified originals
and quarantined bytes keep their existing retention.

When a verified result source reaches its retention deadline, a custodian with local
ledger access can check which candidate jobs are using it. Use the SHA-256 from the
venue submission or the adopted calculation policy and the UTC deadline from the
event's retention record.

```sh
node packages/saika-node/src/source-retention.mjs /office/ledger.sqlite3 sha256:HEX --retain-until 2026-12-02T10:00:00Z --follow
```

The JSON output includes the review time, job and candidate IDs, and active hold
IDs on verified copies. `WITHIN_RETENTION_PERIOD` means the supplied deadline is
still ahead. After the deadline, `WAIT_FOR_JOBS` lists queued or running jobs that
reference the source. With `--follow`, each change appears on a new line and the
review runs again when those jobs finish. Save the output with the retention record.
`EVIDENCE_HOLD` identifies an outstanding hold. `RETAIN_VERIFIED_ORIGINAL` records
the office ledger's policy of keeping verified originals after the review.
The upload transfer deadline is separate from the event's retention period.

### Register an appointment or draft procedure bundle

The operator may set `authorityApprovals` in the node configuration to the path of a
private JSON array. Each entry authorizes one exact payload and identifies how the
appointing authority and source documents were verified at the venue. The service reads
it for each registrar request. A registrar grant alone cannot authorize a change.

Each entry contains `workspaceId`, `meetId`, `principalId`, `authorityId`, `operation`,
`validFrom`, `validUntil`, `verifiedByPersonId`, `verificationMethod`, `payloadDigest`
and `evidenceRefs`. Use the `sha256:`-prefixed digest of the canonical payload bytes for
`payloadDigest`. Reference documents already verified in the same registrar's evidence
store. Registering an appointment also requires `qualificationEvidenceRefs` and
`compatibilityEvidenceRefs`. Keep the approval file under the custody of the enrolling
authority. An ended appointment retains its original term, the end date, reason and
generation history. The service accepts authority policies and procedure bundles in the draft (`UNVERIFIED`) state.

Registry reads follow the recording account. To inspect a policy, manifest, appointment
or bundle that you registered, pass its exact revision in the `revision` query parameter.
The collection lists current revisions registered by your account. An event's adoption
continues to reference its pinned editions when a different registrar records a later revision.

### Review an entrant for office duties in other events

When the appointing authority relies on a domestic provision for duties outside an entrant’s own events, check the applicable clause and the complete entry list for that person at the meet. Upload the reviewed roster cut with meet-wide scope under the registrar’s evidence account. Its JSON contains the `meetId`, `personId`, UTC `asOf` timestamp and `enteredEventIds` array of all events entered by that person as of the cut.

Include that upload’s digest in `compatibilityEvidenceRefs` with kind `SOURCE_SNAPSHOT`. In the local approval for `RegisterOfficialAppointment`, set `domesticAthleteReview` to the current `manifestId` and `manifestRevision`, the exact eligibility `ruleRef` cited in the appointment’s basis, and the `entrySnapshotDigest`. Submit the appointment ID as the command target. The registrar checks the JRSF manifest adopted for the appointment scope, the named person and every assigned event. Meet-wide appointments and assignments that include an entered event fail this review.

The recording registrar can retrieve the decision at `GET /api/v3/resources/appointments/{id}/athlete-review?revision={generation}`. The response identifies the verifier, authority, assigned scope, applicable clause and roster digest. The roster cut reflects the time recorded in `asOf`. If entries or regulations change, review the appointment against the new sources and record the end or replacement of the mandate as applicable. An ended appointment’s original review remains available by generation.

### Register an official delegation

The authority registrar checks the signed instrument and the clause adopted for the meet. Submit `RecordDelegation` with the instrument ID as `targetId`. Its payload names both appointments, the permitted functions, expiry, rule references and the evidence for the instrument. If you have already attached the instrument to the local approval, you can leave the payload’s evidence list empty. The local approval for that payload must include `delegationTerms` with these fields.

| Field                                    | What to verify                                                                                                                                                                          |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `delegationId`, `delegatingPersonId`     | The instrument ID and the person issuing it under the parent appointment                                                                                                                |
| `parentGeneration`, `delegateGeneration` | The current generation of each appointment                                                                                                                                              |
| `scope`, `validFrom`                     | The authorized meet, events or narrower scope, and when duties start                                                                                                                    |
| `manifestId`, `manifestRevision`         | The current adopted edition covering the instrument and its rule references                                                                                                             |
| `sourceDelegationId`, `mayRedelegate`    | Use `null` for functions held by direct appointment. For an onward assignment, identify the previous instrument that permits it. Record whether the new recipient may delegate further. |

Read the instrument at `GET /api/v3/resources/delegations/{id}`. Each onward assignment needs its own verified instrument. It can cover only the functions, scope and term permitted by its source. The receiving official uses their own account and appointment for new work. If the chain ends or its rule basis loses applicability, obtain the required authority before making another filing. Existing minutes and delegation records remain available to their authorized readers.

### File an organizer's proposed timetable change

Enroll the organizer with `schedule-organizer` and the person, appointment ID and generation
of an active `ORGANIZER` appointment authorized for `ProposeScheduleChange` in the affected
scope. Use an evidence-submitter enrollment for the same account to attach the source files.

Prepare a v3 `ProposeScheduleChange` command. Set the target to the proposal ID. Identify the
schedule revision reviewed, the affected scope, the reason and the digest of the proposed
change document. In the document, identify the affected people, desks, venues, transport
arrangements and deadlines. Include the digests of supporting documents in `evidenceRefs`.

```sh
node packages/saika-node/src/schedule-desk.mjs attach --enrollment evidence.json --command proposal.json --file change.pdf
node packages/saika-node/src/schedule-desk.mjs file --enrollment organizer.json --command proposal.json
node packages/saika-node/src/schedule-desk.mjs show --enrollment organizer.json --proposal PROPOSAL_ID
```

Repeat `attach` for each cited source. The filing records the organizer's statement about
meeting timing and the digests of any cited minutes already filed for that scope. An empty
list leaves meeting timing unverified. The original draft preserves the timing evidence
available at filing. A draft has no decision or notice IDs. The responsible official must
review the applicable authority, timing and notifications before the timetable is revised.

An event can adopt an `officeTimetableRule` for ordinary changes to document intake or
delegate transport. The rule names the controlling meeting, the adopted provision and
`REVIEW_EARLY_RETURN_LATE`. File the original proposal command, the change document and
the minutes as exhibits on the schedule variation case. Use the organizer as reporter.
The organizer can name affected recipients in the command’s `affectedRecipientRefs`.

In a manual decision, supply `officeTimetableReview` with the proposal ID, original
command file digest, minutes digest, reviewed schedule revision, subject, ordinary
request classification, disposition and affected recipients. The decision authority
checks the filing against the independently attested meeting time and its uncertainty.
For a request lodged before the meeting, the official may authorize the paper revision.
A later ordinary filing can be returned for review. Unresolved timing keeps the ruling
pending. The decision records its actual issue time. Serve all required recipients,
then record the manual reconciliation against the signed paper revision or returned request.

For an emergency postponement of office reception or delegate transport, the event can adopt an
`officePostponementRule` on a schedule-variation policy. Cite the provision, appoint the decision
authority, specify the consultation roles and identify the recipients for service under
the event's notice policy. File the previous timetable, the disruption report and the proposed
revised circular. The organizer cites the first two as evidence and the revised circular as the
change document. Attach these three documents and the filed proposal command to the case.

In a manual decision, `officePostponement` records the proposal ID and command digest, the original
and revised schedule revisions, the three document digests, the affected recipients and the
postponed date (`null` if still unknown). The official obtains the consultations on that exact
proposal and evidence cut before issuing the decision. File each required receipt of service
and cite the approved circular when reconciling the office timetable. The original proposal,
consultations and notice receipts remain available for a later review.

To register a pre-start schedule with its office owner, add entries to the active Node's
`scheduledRuns` array. Each entry contains the meet `scope` and the v3 `run` record with
state `PLANNED`, lifecycle epoch `0` and control revision `0`. On first startup the owner
saves that schedule in its ledger. Reopening the same configuration preserves later decisions.

A postponement decision can also update a registered run. Include the office timetable
review and a `CHANGE_LIFECYCLE` effect with action `POSTPONE` for that run. Once the
required consultations are filed and the delegate has issued the decision, the organizer
submits `ChangeRunLifecycle` with the decision ID, control revision and lifecycle epoch.
The run records the new `POSTPONED` state. Serve the decision and file the revised
timetable to confirm the remaining effect.

For a cancellation, have the procedure official issue a schedule-variation decision with one
`CHANGE_LIFECYCLE` effect with action `CANCEL` for each affected run. The appointed organizer
submits `ChangeRunLifecycle` with the decision ID and the current lifecycle epoch and control
revision. Read `resources/runs/{id}` to check the resulting state. The decision's application
receipts identify the owner and resulting revision of each run. After an interruption, read
the decision status to identify the outstanding run IDs. Include any required venue returns
and records-custody obligations in that decision.

For a cancellation involving reserved meeting rooms, adopt `officeHallReturnRule` on the
schedule-variation policy. Set `ruleRef` to the adopted clause and `custodianKeyDigest` to
the SHA-256 digest of the venue custodian's DER-encoded Ed25519 public key (SPKI), prefixed
with `sha256:`. File the signed `OfficeHallBooking` as a document in the case. For every
room in that booking, specify a manual effect with `officeHallReturn.bookingDigest` and
`resourceId`, and cite the booking in that effect's evidence.

The procedure official can obtain the outstanding request for each room with:

```sh
node packages/saika-node/src/schedule-desk.mjs hall-return --enrollment official.json --decision DECISION_ID --effect EFFECT_ID
```

Transfer the order through the venue's agreed channel. After releasing the reservation the
custodian returns an `OfficeHallReleased` document containing the order and the release time.
For both kinds of original the envelope has fields `value`, `publicKey` and `signature`.
Sign the canonical wire JSON bytes of `value`; encode the SPKI key and signature as unpadded
base64url. Attach the return document as evidence for that room's application receipt.
The official can confirm the decision once all required receipts have been recorded.

### Record technical meeting minutes

Enroll the recorder with `permission: "meeting-recorder"`, their `personId`, and
the `appointmentId` and `appointmentGeneration` that authorize
`RecordTechnicalMeeting` in the meeting scope. The recorder uses an
evidence-submitter grant for the same account to upload the original minutes
and any source cited for the meeting time.

Submit `RecordTechnicalMeeting` with the meeting ID as the command target,
the verified `minutesDigest`, the scope and the reported attendee appointment
IDs. Record the meeting time and its source in `heldAt`; an unknown occurrence
time can be null. Optional `minuteEntries` classify statements as `PROPOSAL`,
`AGREEMENT` or `REPORTED_FORMAL_DECISION`. The original document remains the
source for what the attendees said. Changes to the adopted event rules require
a separate manifest confirmation.

Follow the returned resource link to read the meeting and append `/minutes`
to download the original file. Reads use the enrolled recorder's account and
person. A retry with the same meeting ID and facts returns the original record.
A different submission for that ID produces a conflict.

### Prepare and file post-meet officials' reports

In the event-adopted procedure bundle, supply a `reportPolicies` entry for each
report. Specify its kind, scope, recipient, case kinds, adopted
rule clauses, allowed channels and the applicable deadline policy ID (or null).
Use `TD` for the technical delegate and `JURY_CHAIR` for the jury chair.
For `INCIDENT` or `APPEAL_REGISTER`, set the responsible `authorRole` in
the adopted policy. An incident report includes the reported facts, incident,
report and receipt times, and references to the submitted evidence. A protest
and appeal register lists each filing with its receipt, entry time, submission
medium, source receipt number and cited decision, when supplied.
Enroll each author as `report-official` with their person ID, appointment ID and
generation. Their appointment must authorize the corresponding operation in scope.

1. Read `GET /api/v3/report-inputs/{policyId}` using the author's credentials.
   For a narrower assignment, supply the URL-encoded JSON scope in the `scope`
   query parameter. Review the recipient, rules, case revisions, decisions,
   notice state, referrals and outstanding work. Each case in a newly generated report
   identifies the scope of its filing. For a partially cancelled meet, use the event IDs
   and the cited decision revisions to look up each event’s disposition. For an older
   report without a case scope, check its original receipt.
2. Submit `GenerateOfficialsReport` with the reviewed `cutDigest`, policy ID,
   scope, kind and a new report ID as target. If the cut has changed, review it
   again. Follow the returned job reference and its `resultRef` to the report.
   Append `/document` to the report URL to download its immutable UTF-8 JSON
   bytes. Their SHA-256 matches `artifactDigest`.
3. Deliver those bytes by the adopted channel. Upload the dispatch evidence
   with an evidence-submitter grant for the same account and scope. Record
   `RecordReportDispatch` against the report ID with its artifact digest,
   recipient, channel, `dispatchEvidence` and an empty `receivedEvidence`.
4. After acknowledgment, upload its evidence and use the same command with
   the earlier entry ID in `dispatchId`, an empty `dispatchEvidence` and the
   new `receivedEvidence`. Each entry has its own resource reference.

### Adopt an event procedure and close a ballot

Set `nodeId` and `ownerEpoch` to the installation's persistent UUIDs before opening a
hearing. The ledger checks them on each configured startup. A
`procedure-official` grant needs the person's independently identified `personId`
and the explicit `caseIds` assigned to them. Record the person's appointment separately
with the relevant scope, term and `eligibleFunctions`. Technical access alone conveys
no power to decide a case.

Use `ConfirmRuleManifest` with the last stored revision (zero for a new manifest) and
the next revision. Supply the adopted documents, printing, date, category and local
adoption evidence, the verified calculation file's digest and the exact procedure bundle
and authority-policy pins. In the registrar's approval add `verifierAttestations`, one
per verifying appointment, with `appointmentId`, `personId`, `generation` and
`evidenceRefs`. Each appointment must authorize `ConfirmRuleManifest` and cover the
event. The immutable registered policy and procedure records become applicable through
that specific manifest. Templates and examples in the contracts carry no event authority.

When replacing an adopted edition with changed rules, one of its verifying officials
records the impact on existing proceedings in `verifierAttestations[].ruleChangeReview`.
Include `previousManifestDigest`, `proposedManifestDigest`, a written `impact`, and an
`evidenceRef` from that official's verified `evidenceRefs`. Compute each digest over
the complete manifest with `authorityPayloadDigest`. A changed proposal requires
its own review. The registry retains the review with the adopted revision.

For an adopted `INDIVIDUAL` procedure, route the case, freeze the evidence and
draft the proposal. Collect any advice the policy requires for that proposal. The deciding
official submits `IssueDecision` for their own appointment, with its current generation
in `authority.individualAppointmentGeneration` and the reviewed consultation IDs.
Use an empty ballot list and null panel, casting-vote and external-verification IDs.
The decision records the official's identity and the evidence used. Enter a written
challenge as a separate receipt, route it under the adopted review procedure and link
the cases. A panel deciding the challenge must record its own votes.

In Director, open **Manage assigned cases** and inspect the case kind and filing
before selecting **Route case for hearing**. The listed procedures match the
filed issue, the event scope and your active appointment. Choose the authority,
record the reason and review the admission status before confirming. An undecided
filing can later be admitted with **Review admissibility**. Director submits the
observed case revision, policy revision and manifest digest with each choice.
Reopen the case if the event procedure has changed.

In a panel hearing, route the case, record the admissibility finding, freeze its
evidence and constitute the panel from the verified appointments. The proposal identifies
the frozen records, the event's policy and the proposed effects. Open deliberations
against that proposal. Each official casts their own ballot. An allowed replacement
identifies the previous ballot. The appointed closer submits `CloseBallot` with the
observed ballot revision. If present members have yet to vote, the policy must
allow a documented close and the closer must supply `outstandingReason`.
Omit that field when all present members have voted. Read the `ballot-cuts` resource and supply its ID and digest
to `IssueDecision`. A later material submission requires a fresh review. Service, dispatch and application have their own records.

If a member's term expires before issuance, the case stays pending. An official
appointed to replace panel members records the outgoing and incoming appointments
with `ReplacePanelMember`, including the prior panel revision, reason and evidence.
The incoming appointment must cover the case. Record verified attendance, conflict
review and the chair with `ConstitutePanel` under the same panel ID at its next
revision. Prepare a fresh proposal on the case's current evidence and open its
deliberation. Members vote again. The previous panel and its sealed ballots remain
available for review by authorized officials.

For a challenge to a decision that excludes ordinary appeals, route the appeal
to the admissibility authority named in the original decision's adopted rules.
If that authority's policy permits `SET_ADMISSIBILITY`, its appointed officials
can hear a proposal to rule the appeal inadmissible. Cite the original finality
provision and record the findings and reasons. Target the appeal case and set
`deadlineDispositionId` to null. Once the decision has been issued, an official
with a local `admissibilityOwner` binding (node ID and epoch) records the
application. Use the appeal case revision after application for
`resultingRevision`. Confirm the receipt and record service to the required
recipients. The original decision remains on its own case.

For an ordinary appeal, use the admissibility authority designated in the
original ruling's appeal policy. An appointed examiner or panel with an
`APPEAL` mandate permitting `SET_ADMISSIBILITY` can issue an affirmative
finding after freezing the exhibits. In `admissionReview`, identify the
appellant, the applicable standing category and its supporting document. For
each deadline or fee policy in the original remedy, cite its ID and the filed
document the examiner used to decide that condition. Record the findings and
reasoning, confirm application and serve the decision. The appeal receipt
continues to identify the original ruling.

An appeal policy can authorize remand through `remandRule`. Identify the
rehearing panel policy, its adopted clause and which previous decision makers
must recuse themselves. After the admission ruling is confirmed and served,
route the admitted appeal to its designated merits panel. The panel can
issue `SET_APPEAL_DISPOSITION` with `REMIT`, identifying the original decision,
a new hearing case ID, the narrower or equal scope, the unresolved issues
and the supporting exhibit. An official with the local `appealDispositionOwner`
binding records application, which advances the appeal case one revision. Once
service and application are confirmed, the merits panel's officials can close the
appeal case as resolved, and the clerk files the new case with `remandDecisionId`,
the designated case ID and the ordered scope. The newly appointed panel freezes its evidence and votes
under its own hearing record. The earlier rulings, ballots, receipts and
notices retain their original references.

To reconsider an issued archival ruling, file a `RECONSIDERATION` case under
the authority named by `reconsiderationAuthorityPolicyId` in the original
adopted appeal policy. The authorization proposal targets the original case
at its current revision. Its `AUTHORIZE_RECONSIDERATION` effect identifies the
decision and the digest of its permitted scope. An appointed official with
the local `reconsiderationOwner` binding records the applied receipt. After
confirmation, the merits officials freeze fresh evidence and issue a successor
under the original procedure with the previous decision as `expectedDecisionHeadId`.
The successor identifies its predecessor and the authorizing decision. Each
venue checks the signed decision history before recording a revised entry.
Earlier decisions, service records and published documents remain accessible.

For a manual outcome on the current case, the adopted policy must permit
`MANUAL_OUTCOME_ONLY`. Give each effect a description, references to uploaded
source documents and `automaticApplication: false`. Issuance sets
`MANUAL_RECONCILIATION_REQUIRED`. To attest to reconciliation, the enrolled
official needs a `manualOutcomeOwner` grant with the local `nodeId` and `epoch`,
and an appointment for `RecordDecisionApplication`. For each effect, start
`applicationRevision` at `"1"` and increment it for each new report. Record
receipt as `RECEIVED` and storage as `STORED`. The owner can also report
`UNKNOWN`, `REJECTED` or `NOT_APPLICABLE`. Use `null` for `resultingRevision`
in these reports. Each report has its own immutable receipt ID.

To suspend selected manual acts during an appeal, first file the appeal against the
original decision. Open a separate `OTHER` case under the adopted appeal policy's
`stayScopePolicyId`. This policy must authorize `SET_STAY`. Use the original
decision ID as the `PROCEDURE` target and its current `decision-status.statusRevision`
as `expectedRevision`. In the effect payload, name the original `decisionId`,
the `appealCaseId` and the affected `effectIds`. Use `status: "STAY"` and
`expiresAt: null` for a stay that requires an explicit release.

After issuance, the appointed official with the local `stayOwner` binding
records an `APPLIED` receipt with the supporting document and the next decision
status revision. From that point, `stayedEffectIds` on the original decision
lists the suspended acts. Other manual acts can still be recorded. A release
requires its own decision with `status: "LIFT"`, the earlier order's decision
ID in `stayOrderId`, and the specific acts being released. An act covered by
another order stays suspended. Confirm the original decision's application
when each act has its own receipt and all stays have been released. Each stay or
release order closes its own case like other decided cases, after its application
is confirmed and the order is served.

A temporary collection point for a paper document copy uses one manual effect.
The adopted authority policy must name the enabling clause in
`officeCopyDeliveryRule` and `ruleRefs`, with a decision-service policy that
identifies the recipients. Include the same clause in the proposal and in
`payload.officeCopyDelivery.ruleRef`. Record the old and new counters in
`fromDesk` and `toDesk`, UTC `validFrom` and exclusive `validUntil`, the
`impact` on recipients and the `recheckCondition`. Set `changeDigest` to the
v3 canonical SHA-256 of the change fields excluding the digest, with the
proposal's `scope` as an additional property. The decision retains the issuing
appointments, adopted manifest digest and original scope.

Reload the case desk to read `deskActions.officeCopyDelivery`. Its state
uses the server clock and the recorded service receipts. An owner reporting
delivery supplies evidence and an observation time within the approved window,
at or after confirmed receipt by every required recipient. The office can file
that attestation after expiry. The original approval period stays fixed.

For a conditional copy desk, include a `correction` in the change. Identify the
initial inspection paper by `findingDigest`, the responsible person by
`responsiblePersonId`, the reserved corrective filing by `workOrderCaseId` and
the UTC deadline by `dueAt`. Cite the finding in the frozen case and the manual
effect. State the outstanding work in `recheckCondition`.

After issuance the assigned person files the work order under a named clerk
enrollment. Include the finding, the v3 canonical JSON of the issued decision
and the completion report as documents. The appointed reviewer checks the work
and files a `STORED` application receipt by the deadline. Its `officeCopyInspection`
identifies the reviewer's person ID in `verifiedByPersonId`, the inspection time
in `verifiedAt` and the separate completion and verification documents in
`completionDigest` and `verificationDigest`. Cite both documents in the receipt.
The office records actual collection with a later application revision after
the inspection has been registered and the required notices received.

After checking the actual outcome, record `APPLIED` with the case revision
after issuance in `resultingRevision`. Include uploaded proof in `evidenceRefs`
and the official's `personId`, observation time (`observedAt`) and signed-off
statement in `manualReconciliation`. An official appointed for
`ConfirmDecisionApplication` submits the `APPLIED` receipt ID for every effect.
The Node checks the issued case revision and clears the restriction. The original
case evidence, results and service records retain their own revisions.

For a ruling that corrects archived individual entries, set `resultOwner` to the
custodian's `nodeId` and `epoch` on both the venue register and its submitter
grant. File a venue edition with that binding. In `DraftDecision`, identify
each `ENTRY` by its entry ID, owner and the filed venue's `sourceRevision`.
An expected entry missing from that edition stays unclassified until the
venue submits its documented result.
Give each target one `SET_ENTRY_STATUS` effect with the adjudicated `DNS`,
`DNF` or `DSQ` and its entry ID. The venue's rule basis must include the
manifest adopted for that procedure. Review and issue the proposal as usual.

Each custodian submits a venue sheet through `SubmitVenueResult`. Include
the effect's `ApplicationReceipt` in the entry's `decisionApplication`.
Receipt and storage reports retain the original entry version and leave
`resultingRevision` null. For `APPLIED`, file a new result version with the
ordered `qualification.status`, set `resultingRevision` to the sheet's
`sourceRevision`, and reference the attached qualification original in
`evidenceRefs`. The submitter's appointment must cover both venue submission
and application recording. Number reports for each effect from one.

An appointed official can read the per-effect reports in `application-receipts`.
Use the current `APPLIED` receipt ID for each effect in
`ConfirmDecisionApplication`. The office checks every entry's current version
before confirmation, closure and final publication. Earlier submissions and
their receipts remain available in the ledger.

After service, open the case in Director and choose **Close resolved case**.
Review the decision and service references, enter the reason and confirm.
Closure requires a current appointment, confirmed receipt by every required
recipient, the same case revision used for reconciliation (for a remand, the
revision its application recorded), and no outstanding appeal or applicable
deadline review. The closure record preserves the decision
and status revisions, application receipts, service records, reason and official.

The Director ballot desk reads the authenticated official’s `personId` from
`GET /api/v3/capabilities`. It pins that identity with `If-Saika-Person` on
subsequent requests. A changed identity returns HTTP 412. The `viewer` on each
deliberation includes the official's own current vote, permitted actions and,
after closure, the final ballot IDs. An official appointed solely to close voting
can read the sealed summary. Officials authorized to issue the decision, and the
appointed chair eligible to cast a deciding vote, can audit the sealed choices.

To record the referral at its local target, enroll the designated person's client
certificate with a `procedure-official` grant for this case and `referralOwner`
containing the registered `nodeId` and `epoch`. The current appointment must cover
`RecordDecisionApplication`. Submit the issued decision's ID and revision, proposal
digest, effect ID, target ID and owner pins in an `APPLIED` application receipt.
Compute `targetSetDigest` from the canonical `affectedTargets` array. In this
single-target profile, `applicationRevision` is `"1"`. Issuance advances the case
one revision from the proposal's target pin, and recording the referral advances
it once more. Supply that second revision as the decimal string `resultingRevision`.
The Node independently reconstructs both transitions and the digest of the resulting
case. The referral destination, ID and operator are recorded in the local ledger.

The returned `application-receipts` resource identifies this entry. A currently
appointed `ConfirmDecisionApplication` official submits the decision ID, revision,
target set digest and the exact receipt ID in `receiptIds`. The Node checks the live
case head before changing the decision's application status from `PENDING` to
`APPLIED`. Service and dispatch require separate evidence. A changed head, owner
epoch, unresolved stay, rule change, multiple targets or additional effects require
review. This profile covers a native decision on its own local case with an adopted
appeal policy specifying `automaticStay: NONE`.

Use `RecordAppealReceipt` to preserve an appeal and the decision identified by the
appellant. A receipt starts a separate case even when the cited decision is unavailable
or ordinary appeal is restricted. Admissibility and stays require a separate determination.

### Exchange archived rulings between independent venue ledgers

Configure the same venue result register and adopted rule digest on the office and venue Nodes.
Use a different SQLite database, Node ID, owner epoch and Ed25519 signing key at each installation.
In each Node's configuration set `venueRecordExchange.signingKeyFile` to its local private key file.
At the office, populate `venueRecordExchange.owners` with one object per venue containing its
`nodeId`, `epoch` and `publicKeyFile`. At a venue, set `venueRecordExchange.issuer` to an object
with those fields for the issuing office. Paths resolve relative to that Node's configuration.
Verify public keys with their operators during enrollment. A signing key change requires a new epoch.

1. On the venue Node, attach the originals and submit the baseline edition. The stored receipt
   contains its `ownerAttestation`. Attach the same originals to the office and forward the edition.
   Keep the manifest and submission ID identical. Use the receiving ledger's current
   `expectedMeetRevision` and a command ID for that filing.
2. Once the official issues the ruling, retrieve this entry's signed instruction with the venue's
   office enrollment. Include it in the venue sheet row as `issuedOrder`, alongside `decisionApplication`.
3. Attach the originals, then submit the correction to the venue Node. Its transaction checks the
   issuing office, the custodian's appointment, the original venue edition and the reported effect.
   Forward the accepted edition to the office as in step 1. The office verifies the venue signature
   and checks the instruction against the current ruling. If a link is interrupted, keep the command
   and originals and retry. Pending venues remain visible in Director until their corrections arrive.

```sh
node packages/saika-node/src/venue-results-desk.mjs entry-order --enrollment venue-at-office.json --decision DECISION_UUID --entry ENTRY_UUID
node packages/saika-node/src/venue-results-desk.mjs forward --enrollment venue-at-office.json --owner-enrollment venue-local.json --command office-submission.json
```

For an independent implementation, remove `signature` from the wire object to get `value`.
Use Ed25519 on the restricted canonical JSON bytes of `{"domain": D, "value": value}`.
For the instruction, `D` is `saika.archived-results.v1/ArchivedEntryOrder`. For the stored
edition, use `saika.archived-results.v1/VenueEditionAttestation`. Encode the 64-byte signature
as unpadded base64url. The office retains the venue's signed recording time and appointment
alongside the office's own filing time and appointment.

### Record dispatch and receipt of a decision

Assign the notifier to the case and give their current appointment the
`RecordDecisionNotice` function. A clerk or an official in the adopted authority
roles can record service. The issued decision pins the notice policy and the
recipients identified by its `recipientSources`. Supported sources are the
reporter, the representative and the parties with submissions at the decision's
evidence revision. An incomplete recipient plan leaves service under review.

Submit a `RecordDecisionNotice` command for each dispatch, receipt, refusal or
failed delivery. Set `service` to identify the event, issued decision revision and
canonical SHA-256 digest, and the recording appointment and generation. Record the
channel, recipients, event time and evidence in the notice. For a rendered copy,
supply its verified `servedContentDigest` and separate evidence of its correspondence
to the issued version in `copyVerificationRefs`. A receipt identifies the individual
who received the document and carries service proof or signed minutes. Link a
follow-up to the dispatch using `sourceNoticeId`. A transport acknowledgement can
document dispatch. Proxy receipt requires a separate determination.

Read the returned `notices` resource for the recorder, entry time and deadline
review status. Read `decision-status` for the notice IDs and the recipients whose
receipt remains outstanding. A deadline policy is recorded for an official's
determination. Repeated dispatches preserve earlier evidence and start no clock.

If a served JSON copy transcribed the findings or reasoning incorrectly, the individual official
named by the issued procedure's correction policy can record a corrected dispatch. The official
needs a current appointment for issuance and notice recording and access to the archived copy.
Set `service.copyCorrection` to the original dispatch or receipt ID (`originalNoticeId`), the
adopted `authorityPolicyId` and `policyRevision`, the affected `changedFields` and the `reason`.
Use the original recipients and the canonical issued decision digest for `servedContentDigest`.
The office compares the earlier copy with the issued decision, saves a separate dispatch, and
preserves the original service history. A change to the ruling itself requires the applicable
review procedure. Record actual receipt of the corrected copy as a separate event.

### Link filings and hand over a case

In Director, open **Ballot desk**, connect as the assigned official, then select
**Manage assigned cases**. Each case shows the operations available under your
current appointment. To link filings, select a routed case and enter the other
case IDs. Each filing retains its own receipt, claimant and procedural history.
For an appeal link, select the appeal as the starting case. The Node checks that
its cited decision belongs to the other case. Reading either filing requires
separate access.

For an appeal, assign the reviewer both the appeal and the case containing the
original decision. Open the appeal and choose **Route appeal for admissibility
review**. The desk shows the original decision revision, its finality clauses
and the authority designated to review admissibility. The Node uses the event
procedure in force for the original decision, including after a later adoption.

If new evidence calls the issuer's qualifications into question, cite the
original decision, appointment and generation in the review filing and attach
the evidence. If the appointing authority ends the appointment, the registrar
records its reason, effective time and supporting material with
`EndOfficialAppointment`. The registrar can retrieve the appointment as issued
with `GET /api/v3/resources/appointments/{id}?revision={generation}`.
An assigned reviewer can link the review to the original case and check the
decision's affected targets and service history.
The routing record preserves those references and your reason. The appeal remains
undecided while it awaits an authorized determination. The desk also shows the
separate clerical correction authority when the original procedure designates one.
An issued inadmissibility decision records the original decision revision, finality
clauses and correction authority under `appealReview`. Serve the ruling with those
references. The ruling preserves the distinction between the two jurisdictions.

For a specialist referral, register an `EXTERNAL_RECORD_ONLY` authority policy
for the case kind with the allowed names in `referralAuthorities`, and adopt it
in the event's rule manifest. Assign the relevant case IDs and functions
(`RouteCase`, `LinkCases`, `ReferToExternalAuthority` or `CloseProcedureCase`)
to the responsible officials through the grant and appointment. At the desk,
select the adopted procedure, then the receiving authority. A specialist referral
leaves admissibility undecided. For a panel decision, the receiving authority
comes from its confirmed local referral effect.

Case and routing revisions are decimal strings on the wire. Keep them as strings when
copying a saved revision into a command. If a routing change returns
`REVISION_EXHAUSTED`, the case or its routing history has reached the signed 64-bit
limit. The last saved record remains available and the attempted change was rolled back.

If a successor takes custody after the event, enter the successor's person ID in
the handover record and list each outstanding obligation. Give the successor a
separate client certificate and grant for the assigned cases. Record the new
appointment with its authorized functions and term, and revoke the outgoing
grant. The successor can then check the original receipt and custody record
using their own account.

Record delivery and acceptance through the venue's designated channel. To close
the local filing, supply the receiving person's ID, next action, reason, and
verified evidence of acceptance and notification. Select **Closed with outstanding
work** and identify the obligations when follow-up remains. A new submission
after referral requires a new review and referral before closure. The specialist
files, linked cases and appeals keep their own status. Case-register replication
shares the revision and digest with enrolled venues. It does not deliver private
documents to the receiving authority.

API clients request the assigned official's view using
`GET /api/v3/resources/cases/{id}?deskActions=1`. Use its current case revision
for referral and closure, and the returned notice and application references
for closing an issued referral. Keep the original command ID when retrying after
an interrupted acknowledgement.

## Public extract of an issued ruling

An authority policy may name an adopted disclosure clause in `publicExtractRule`. A native decision proposal can then include a separately written `publicExtract` with a public reference, outcome, reasons and review instructions. Include the disclosure clause in the proposal's rule references. The deciding officials review the public wording alongside the private proposal before approving its digest.

Create a fresh archive at the records office and use its independently saved digest to extract the current ruling. The command emits JSON only after verifying the archive, the issued decision, its current status in that snapshot and the policy edition governing the ruling.

```sh
node packages/saika-node/src/archive.mjs public-ruling ARCHIVE DECISION_ID --sha256 LEDGER_SHA256
```

The public copy gives the snapshot time, the adopted disclosure clause and the original ordinary appeal provisions. Its deadline fields describe the governing rule. Individual service and any resulting filing deadline remain in the private case file. Keep names, medical information and private submissions out of the four public text fields when drafting. A decision under review, superseded or subject to a recorded stay needs a fresh review before another public copy can be prepared.

## Back up and restore

Before reopening an existing ledger in `ACTIVE` mode, Node reads the committed
database and its WAL and checks SQLite integrity and foreign keys. If the check
fails, preserve the database and its journals together. Verify a backup against
its independently retained digest and receipt, restore it to a new directory,
and inspect that copy in `RECOVERY` mode.

If the configuration file is missing and the original ledger remains on disk, use the
archive tool from the extracted distribution to identify the ledger offline:

```sh
node packages/saika-node/src/archive.mjs create DATABASE NEW_DIRECTORY
node packages/saika-node/src/archive.mjs verify NEW_DIRECTORY --sha256 DIGEST --receipt RECEIPT.json
```

Use the original database path, a new backup directory, the backup's `file.sha256`,
and a receipt retained by the office. Compare the verified `metadata.workspaceId`
and `metadata.meetId` with the independently retained service configuration. Restore
that configuration and confirm the original database path before restarting the service.

For scheduled protection, provision an archive root on a physically independent medium and a private receipt directory that remains readable during an archive outage. Give each source ledger and archive root its own receipt directory. The custodian's media record is JSON containing absolute `sourcePath` and `archiveRoot`, distinct `sourceMedium` and `archiveMedium` identifiers, `verifiedBy` and the evidence for independence in `basis`. The command also checks the mounted filesystems. Schedule the first command every five minutes.

```sh
node packages/saika-node/src/archive.mjs protect DATABASE ARCHIVE_ROOT --storage-evidence media.json --archive-receipt RECEIPTS
node packages/saika-node/src/archive.mjs protection-status ARCHIVE_ROOT --archive-receipt RECEIPTS
```

Each successful attempt produces a separate archive, verifies the stored database and records its SHA-256, local receipt range and contiguous position for each enrolled stream. A failed attempt returns a nonzero exit status and the last confirmed coverage. `recoveryPointAgeMs` measures the age of the last confirmed snapshot from the start of its copy. Above 300,000 milliseconds the status is `RECOVERY_POINT_OVERDUE`. An empty receipt directory yields `NO_VERIFIED_ARCHIVE`. A clock earlier than the last confirmation yields `CLOCK_UNCERTAIN`. In both cases the reported age is null.

For a recovery host with a pinned office protocol SDK, retain `officeProtocolSha256`
from the independently verified distribution’s `distribution.json`. An older distribution
may omit this field. The digest covers the runtime files of the office SDK: the protocol's `v3` modules,
the schema and the registries, each under its package subpath. The package manifest is not part of it. List
them with `node packages/saika-node/src/archive.mjs protocol-info`. To check a mounted backup,
restore it or start the recovery service, add `--protocol-sha256 APPROVED_DIGEST` to
`archive.mjs verify`, `archive.mjs restore` or `main.mjs --config recovery.json`.
A mismatch stops the operation before the ledger is accessed. Check the separate digest
of the entire distribution when installing it. Consult the authenticated capabilities
response for the operations available in the selected profile.

If a stop request cannot be recorded, the requesting client displays the venue emergency procedure reminder.
The local service monitor emits `STOP_REQUEST_UNRECORDED` with the command and target IDs. The response retains
the cause and its correlation ID. Equipment status still requires independent confirmation at the venue.

For a published individual qualification report, retain its exported HTML digest
and publication ID separately. Preserve the verified office distribution (including
its wire schema and renderer) and a compatible Node.js runtime with independently
recorded package and runtime hashes. Keep these alongside the archive, outside its
`snapshot` directory. Repeat this check offline at archival review and after media
migration, using the retained binaries:

```sh
node packages/saika-node/src/archive.mjs verify ARCHIVE --sha256 LEDGER_SHA256 --publication PUBLICATION_ID --document-sha256 HTML_SHA256
```

The tool re-renders the issued edition from its frozen sources and adopted rule
revision, verifies signed venue submissions with their archived public keys, and
compares both the stored and reproduced report with the issued artifact. Keep the
dated output with the independent receipt. The report lists the calculation bundle,
rule document editions and clauses, schema and renderer digests and, for each signed
submission, the SHA-256 fingerprint of its verification key. Unsigned submissions
have a null fingerprint. The command opens no service and reads the snapshot in place.

To try another qualification ranking policy against a published edition, use its
publication ID and a separate UTF-8 `QualificationRankingPolicy` file. Set its
scope to the original scope and cite the trial rule edition and clause. For
example, an empty `tieBreaks` array, null `seriesCount` and `SHARED_RANK` assign
a shared rank to equal totals.

```sh
node packages/saika-node/src/archive.mjs compare-rules ARCHIVE --publication PUBLICATION_ID --policy trial.json --sha256 LEDGER_SHA256 --document-sha256 HTML_SHA256
```

The installed engine uses the inputs frozen for that edition. The JSON report
identifies the issued and trial policies and renderers, and lists each changed
rank with its entry, venue submission and result revision. Its comparison input
digest identifies a repeat run with the same inputs. `UNRESOLVED` (exit code 2)
reports missing tie evidence or an outstanding decision. Keep the report separately.
The command reads the issued ranks from the archived table and opens the ledger
in read-only mode. Use the retained renderer and `verify` to reproduce the original.

To practise offline, run the [recovery drill](src/recovery-drill.mjs) from the extracted distribution:

```sh
node packages/saika-node/src/recovery-drill.mjs office-practice
```

Choose a new directory on a local drive. The exercise files two synthetic originals and takes a
backup between them. Check the output for `RECOVERY_HOLD`, `PAPER-001` in `recoveredOriginals`,
and `PAPER-002` in `outsideBackup`. The first original was compared byte for byte with the
restored copy. The second arrived after the backup. The practice directory holds both originals,
the backup and the restored ledger for inspection.

The archive includes a consistent SQLite snapshot and a manifest of its identity,
schema and digest. Blob content lives in the same snapshot. Use separate storage for
the archive, and keep the server's credentials under independent custody.

If electronic intake is unavailable and no administrator with valid credentials
can restore it, use the event's designated paper intake and retain the original receipt numbers.
Record the interruption time and contact the custodian named in the local recovery
procedure. A custodian with authorized filesystem access can create an offline
archive of the existing ledger and check it against independently held receipts.
If filesystem access is also unavailable, preserve the original media for that
custodian. An archive preserves records but supplies no user grants or private
keys. Electronic service cannot resume until an authorized administrator can
establish valid credentials. Keep outstanding paper filings for reconciliation.

Archive creation, verification and restore check each active hold against the upload
IDs protected from expiry. Every received range must be present and contiguous up to
the recorded offset. A missing upload, range or protection entry stops publication.
For an unfinished upload this check covers the received length. The SHA-256 of the
declared complete original is checked when the upload is verified.

```sh
node packages/saika-node/src/archive.mjs create data/ledger.sqlite3 /archives/meet-01
node packages/saika-node/src/archive.mjs verify /archives/meet-01 --sha256 EXPECTED_LEDGER_SHA256
node packages/saika-node/src/archive.mjs restore /archives/meet-01 /recovery/meet-01 --sha256 EXPECTED_LEDGER_SHA256
```

`--sha256` is optional for `verify`, `restore` and the archive checks in this README. Without
it, a command checks the snapshot only against the archive's own manifest, so an older but
intact archive also passes. Pass the independently retained digest whenever you have it.
`export-observation-assessment`, `export-legacy-ruling` and `office-closeout.mjs` require it.

To compare the storage currently holding a verified archive and a local ledger for the
same meet, add `--compare-storage-with data/ledger.sqlite3` to `verify`.
To compare two archives with matching workspace and meet IDs, pass the other archive's
`snapshot/ledger.sqlite3` to that option.
The `storageComparison.filesystem` field reports `SAME`, `DIFFERENT` or `UNKNOWN`
using the operating system's filesystem identifiers. Two directories on the same
filesystem share its failure risk. Distinct filesystems can be partitions of one disk.
Confirm the physical media and failure domains separately before counting a copy
as independent. The comparison leaves the original evidence in place.

Create and restore require new destination directories. To inspect the restored data,
point a separate configuration at `/recovery/meet-01/recovery/ledger.sqlite3`, use the
original workspace and meet IDs, and set `mode` to `RECOVERY`. Provision the inspection
host with a new `profileId`, a separate TLS key and certificate, and its own client
enrollments. An active service records its profile ID and SHA-256 digest of the TLS
public key in its ledger. Both `RECOVERY` and `REPLAY` check these records before
listening, open the database read-only, and omit venue exchange. A restored ledger
carries a recovery hold that prevents active startup.

For a ledger that predates this identity history, supply `recoverySourceIdentity`
in the inspection configuration. Use the original service's independently retained
`profileId` and `publicKeySha256` (64 lowercase hex digits). To obtain the digest
from the original public server certificate, run:

```sh
node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { createHash, X509Certificate } from "node:crypto";
  const cert = new X509Certificate(readFileSync(process.argv[1]));
  const key = cert.publicKey.export({ type: "spki", format: "der" });
  console.log(createHash("sha256").update(key).digest("hex"));
' /path/to/original-server.pem
```

If the original identity is unknown, the archive can still be verified locally.

When the original ledger is unavailable, check each candidate backup against
independently retained original receipts, issued decisions and service notices. Use a separate
command for each backup, with its own saved digest.

```sh
node packages/saika-node/src/archive.mjs compare-records /archives/meet-01 --sha256 EXPECTED_LEDGER_SHA256 --receipt receipt.json --decision decision.json --notice service-notice.json
```

The report identifies the snapshot, workspace and meet. Each supplied record
appears in the input order for its type with status `MATCH`, `MISSING` or
`DIFFERENT`. Several copies of the same receipt or ruling can be checked
together. For a service notice, supply the full recorded JSON from the authorized
`notices` resource. The report includes its case, decision and notice IDs.
Two snapshots can contain the same ruling while only one records delivery.
Exit status 0 means all supplied records matched, 2 indicates gaps or
differences, and 1 indicates that the comparison could not be performed.
Keep the report with its source copies. Records for which no copy was supplied
still need independent review. Use `restore` with the selected digest and
required records to create an isolated recovery ledger.

To compare one docket across two verified snapshots, use the saved digests in
the same order as the archive paths.

```sh
node packages/saika-node/src/archive.mjs compare-case /archives/left /archives/right --case CASE_ID --sha256 LEFT_DIGEST --other-sha256 RIGHT_DIGEST
```

Check the workspace, meet, and each snapshot's writer node and epoch. Older
ledgers may have no recorded writer. The report identifies the last common
case revision and the first differing entry. `DIVERGED` means both snapshots
contain a different entry at that revision. `LEFT_ONLY_REVISIONS` and
`RIGHT_ONLY_REVISIONS` identify a longer history on one side. `MATCH` covers
the receipt and consecutive case revisions. `MISSING` means neither snapshot
contains the case. Exit codes are 0 for a match, 2 for differences or absence,
and 1 when the comparison cannot be performed.

Preserve both snapshots. Restore a candidate into an isolated recovery directory
and check the disputed entries against independent receipts, rulings and original
documents. Use `compare-records` for individual rulings, which have their own
versions. An authorized official can file the surviving accounts as evidence and
record a reconciliation under the applicable procedure. Keep the comparison and
the decision with the case. A comparison never chooses a writer or merges ledgers.

When an office sender is restored from an earlier backup, compare it with a
snapshot from an independent node that received its case markers. Supply the
original sender's node ID and store epoch, and both separately recorded hashes.

```sh
node packages/saika-node/src/archive.mjs compare-origin /archives/sender /archives/receiver --origin NODE_ID --epoch STORE_EPOCH --sha256 SENDER_DIGEST --other-sha256 RECEIVER_DIGEST
```

`commonThrough` is the end of the verified common prefix. If one archive
extends it, `remaining` gives the first and last sequence numbers held only
on that side. A conflicting prefix or a gap requires review of both originals.
Case markers identify docket revisions. Use the original receipts and documents
to recover the corresponding submissions.

Keep the restored ledger in recovery hold. To resume filing, provision a fresh
database with a new sender node ID, store epoch and keys, then enroll the new
sender on the receiving node. Preserve the receiver's existing ledger so that
its old stream can still be checked independently of the new stream.

When a venue retains its original submission sheet but the office ledger is unavailable,
use the offline command below. Supply a separate paper file for each original you wish to compare.

```sh
node packages/saika-node/src/archive.mjs inspect-return venue-sheet.json --paper venue-original.json
```

The inventory preserves the written values, entry versions, submitting venue, epoch and
submission revision. `entriesWithoutSourceDigest` identifies entries whose source was
unspecified. `missingSourceDigests` identifies referenced originals without a matching
copy among the files supplied. Add `--document-sha256 HEX` to check the independently
recorded digest of the submission sheet. Verify receipt by the office, decisions, their
application and publication against separate records. The venue sheet does not contain the
node's command ledger. Its absence is reported in `commandHistory`.

If only an issued result HTML and independent paper copies survive, inventory them locally:

```sh
node packages/saika-node/src/archive.mjs inspect-result issued.html --paper venue-original.json --paper independent-scan.pdf
```

Add `--document-sha256 HEX` when an independently retained hash is available. The
inventory includes the identifiers and edition printed on the form. For qualification
standings it also includes each printed rank, total or status, venue submission,
result version and source digest. `missingSourceDigests` lists references with no
byte-identical file among the supplied copies. A venue information sheet only supplies
header identification. Compare the visible values on independent scans by hand.
Issuance status, acquisition history and previous rulings require separate evidence.
To supplement the record, file the copies and inventory in a new case. An appointed
official can issue a manual outcome documenting the evidence and remaining gaps.
Retain its decision ID alongside the original edition.

Keep the `file.sha256` from each completed backup with its workspace, meet and time
on an independent system. Supply that digest with `--sha256` to verify or restore a
specific snapshot. A different valid snapshot fails the check before the restore
directory is created. Without a separately held checkpoint, verification checks
the archive's internal consistency. If both nodes and all checkpoints roll back
together, those copies alone cannot establish which records are missing.

To check which issued rulings a backup contains, keep the full JSON responses from
`GET /api/v3/resources/decisions/{id}` in separate private storage. Pass each saved
response to `verify` or `restore` with `--decision FILE`. The check compares the
case, version and full record of each supplied decision. A missing or different
ruling stops recovery before it creates the destination. The restore receipt's
`verifiedDecisions` lists the IDs compared. Rulings without an independent copy
and later service or application records require separate reconciliation.

The filing clerk can retrieve the original intake at any time using
`GET /api/v3/resources/cases/{id}?revision=1`. Keep the full JSON response independently.
Pass one `--receipt FILE` per original when verifying or restoring a backup. The
command checks the complete intake, including its receipt number, source paper
reference, time evidence and clerk attribution. A missing or different receipt
stops the restore before it creates the destination. The output lists the matched
receipt numbers in `verifiedReceipts`. Later changes to the case require separate
reconciliation. Each `--decision`, `--receipt` and `--notice` file must be a regular local
JSON file of at most 256 KiB.

To draft a list from the current final standings in a saved archive, run
`archive.mjs draft-selection ARCHIVE PUBLICATION_ID ROUND_ID --sha256 LEDGER_SHA256`.
The event's adopted selection terms set the number of places. Its rule for the named round
sets the opening scores. The output contains the proposed `list`, the source result revisions
in list order, and the rules used. Send the draft through the event's selection approval process.
If the archive records a correction, review, or tie at the cutoff, resolve it before using the list.
When a withdrawal ruling changes the list for that round, the reader waits for notice and
application. Once confirmed, it returns the filed replacement list with state `FILED_SELECTION`,
the decision and the digest of the approved list. `check-selection --check-current` compares the
submitted list with that ruling. The historical rank check still uses the original final standings.

To check a previously filed selection list against its issued final standings, run
`archive.mjs check-selection ARCHIVE FILED_LIST.json --sha256 LEDGER_SHA256`. The list identifies
the source `publicationId`, `scopeId`, `documentDigest` and the filed `entryIds`. For a fixed
number of places, the event's adopted final publication policy must contain `archivedSelection`
with `method: "FIXED_PLACES_BY_ISSUED_RANK"`, the number of `places` and its adopted `ruleRef`.
The report records the archive, list and published document digests. A tie spanning the last place,
too few ranked entrants or missing terms returns `OFFICIAL_REVIEW_REQUIRED`. A list inconsistent
with the recorded places returns `FILED_LIST_DIFFERS`. Both need review and exit with status 2.

For each entry on the submitted list, `filedResultRevisions` identifies its source result revision
when the issued standings contain it. If the list names a destination in `selectionRoundId`, that
ID must agree with any attached opening-score sheet. Conflicting round IDs require office review.

A roster can identify its scheduled run in `nextRound.runId`. When an entrant withdraws,
the original roster, replacement roster and independently filed round-status report must
agree on that run ID. The archived ruling retains the report and both roster digests.
For a roster naming a run, `--check-current` reports `FILED_DESTINATION_RUN_UNCONFIRMED`
when the published ranks match but no withdrawal ruling corroborates the filed destination.

With `--check-current`, the reader also checks the publication status at the
archived cutoff. If a correction is pending or the source edition has been
replaced, the command exits with status 2 and preserves the original assessment.
When the replacement is a current final edition, the response also compares the same
submitted list against its ranks and adopted selection terms. File both assessments
with the selection review case, even if the listed entrants still match.

After corrected final results are issued, a newly approved selection list for the
same round and run can be filed with `ConfirmAdvancement`. Use the existing
advancement ID and its current revision in `expectedAdvancementRevision`.
Include the corrected candidate, the filed list digest and its new ruling.
The officer needs access to both selection cases. Read an earlier selection with
`GET /api/v3/resources/advancements/ID?revision=1`. Its recorded entries and
source edition remain available, with the review status against the current ruling.

When a selected entrant withdraws before the next round, file an eligibility case for
the affected round. Include the signed `FiledSelectionWithdrawal`, the separate
`FiledSelectionRoundStatus` for that withdrawal, and the original and proposed
`FiledSelectionList`. Both lists must name the same `selectionRoundId`, result scope
and issued standings. Identify the signer as the reporter and retain the independent
source of the round-status paper.

The hearing's adopted `selectionWithdrawalRule` identifies the event, round, result
scope, governing clause, fixed deadline and substitution terms. The official records a
manual `selectionWithdrawal` decision citing the four document digests and the withdrawn
entry. The central receipt time determines whether the filing met the cutoff.
`NO_SUBSTITUTION` permits a vacancy. Under `NEXT_ISSUED_RANK`, a timely filing can
name an untied eligible substitute from the issued ranks. A tied substitute place,
unresolved start status, or standings under review requires further review. Serve the
recipients and reconcile the exact revised paper. A later withdrawal cites the last
confirmed list and retains the earlier decisions.

Run `archive.mjs selection-withdrawal ARCHIVE DECISION_ID --sha256 LEDGER_SHA256`
to compare the filed papers with the ruling, the authority, the deadline and the
archived standings. The report also identifies a superseded decision or a source that
subsequently went under review.

To review a deduction across archived individual standings, team standings and the filed selection,
use `archive.mjs compare-ranking-papers ARCHIVE FILED_LIST ORIGINAL_TEAMS REVISED_TEAMS --sha256 LEDGER_SHA256`.
Each team paper follows `FiledTeamStandings` and identifies the individual edition it cites by
`scopeId`, `publicationId` and `documentDigest`. Each row in `teams` gives the filed `teamId`,
`rank`, `totalX10` in tenths of a point, and the `entryId` and `resultRevisionId` of each
credited member in `members`. Use `null` for an unknown rank or total.

After a replacement final edition has been issued, `rankingImpact` identifies the changed
individual entries and affected teams, including a team that moves up with the same total.
It reports missing ranks, totals or membership under `incompleteTeams` and hashes both team files.
Keep those files and the report with the review case. The individual ranks come from the archived
publications. The team ranks and totals come from the supplied papers. The command exits with
status 2 pending an official review. A team document that cites the wrong edition or an
unmatched member revision fails validation.

When the filed sheet also specifies opening scores for a subsequent round, include
`nextRound.roundId` and one `nextRound.openingScores` row per selected entry. Each row has
`entryId` and `initialScoreX10` in tenths of a point. Configure `archivedSelection.openingScoreRules`
with the destination `roundId`, an adopted `ruleRef` and the method specified by that clause.
`START_AT_ZERO` and `CARRY_ISSUED_TOTAL` are supported. The archive compares each filed value
with that rule and cites the prior result revision. A mismatch returns `FILED_OPENING_SCORES_DIFFER`.
A round without a matching clause requires official review.

### Check a historical interval against filed compensation papers

Use `archive.mjs inspect-collection ARCHIVE CASE_ID PLAN_DIGEST --sha256 LEDGER_SHA256` to compare a filed collection plan with original envelopes imported from offline media. File the plan as an original case document with media type `application/vnd.saika.collection-plan+json`. Include its workspace, meet, plan and result register identifiers (`workspaceId`, `meetId`, `planId`, `scopeId`) and the ordered v3 `segments` array. The command inspects imports recorded after that filing. Each source artifact must be a v3 `CaptureRecord` with media type `application/vnd.saika.capture-record+json`, filed by its own registered source in the planned generation. The office also checks originals cited by entries in signed venue editions. A matching original identifies its source filing by `importId` for offline imports or `submissionId` for signed editions. A file attachment alone does not establish receipt under the plan. The output retains required and supplemental segments, including segments with zero records. Exit status 2 identifies an unobserved required segment. An observed segment identifies one original and its sequence number.

To review incoming offline originals while the office is running, file that plan with the scheduled `runId` and a decimal-string `revision`. On the scheduled run's configuration entry, set `collectionPlan` to `{ "caseId": "...", "planDigest": "sha256:..." }`. The filing and venue register must cover the same scope as the scheduled run. The first registration fixes the plan and the import boundary in the ledger. The appointed organizer can run `schedule-desk.mjs collection --enrollment FILE --run RUN_ID` to review required sources. Original records submitted before registration are excluded. The report includes a count of invalid typed records.

For a signed offline export, include the source's Ed25519 public key (PEM SubjectPublicKeyInfo) in the filed plan's `sealPublicKeys` object, keyed by segment ID. The source signs the UTF-8 string `saika.archived-collection-seal.v1`, a newline, and the `sha256:` digest of the canonical wire JSON statement `{ workspaceId, meetId, planId, sourceInstanceId, seal }`. The seal includes its supporting references. The appointed venue submitter files `{ statement, signature }` (base64 signature) as an original blob of type `application/vnd.saika.capture-seal+json`, then submits `SubmitCaptureSeal` for that seal ID with the blob digest added as its single `SOURCE_SNAPSHOT` reference. Revisions must name the prior seal and preserve or extend its end.

The submitter can read `GET /api/v3/resources/ledger-outcomes/{sealId}/recovery-request`. Each entry in `missingRanges` gives the inclusive `firstSeq` and `finalSeq` to resubmit through the usual offline import. The organizer's collection report shows the same request for that segment. Conflicting originals or records beyond the signed end require review. A pinned archive reports exit status 2 while a required segment has a pending request or requires review. If the registered plan fails the filing integrity check, for example because its receipt no longer cites it, the collection report, seal submissions and recovery requests answer `409 COLLECTION_PLAN_REVIEW_REQUIRED`. A missing document gives `404 NOT_FOUND`. Missing chunks give `503 STORAGE_FAULT`. Invalid JSON gives `500 INTERNAL_ERROR` and invalid plan IDs give `422 INVALID_RECORD`. Compare the ledger with its archive.

Run `archive.mjs check-filed-interval ARCHIVE DECISION_ID ATTEMPT_ID INTERVAL_ID --sha256 LEDGER_SHA256`.
Attach the frozen interval and compensation records to the historical case as
`application/vnd.saika.filed-interval-accounting+json`. Each `FiledIntervalAccounting`
identifies the attempt, interval and original register digest. Use `DOCUMENTED_FREEZE`,
`ELAPSED_CREDIT` or `SEPARATE_ALLOWANCE` for its kind. Record the supporting document
in `basisDigest` and give the inclusive start and exclusive end as millisecond offsets
from the original interval. Admit the papers and their sources in the receipt or a frozen
evidence submission and cite the accounting papers in the documentary decision.

The report identifies overlaps and the two documents involved. Different interval
originals, missing records and a separate allowance citing the interval original or
reusing the grounds for a freeze or elapsed credit require review. `unsupportedAllowances`
identifies the allowance documents that need independent grounds. Exit status 0 records that the supplied freeze and credit papers had
no overlapping portion. The command reads the archive and leaves the decision intact.

For papers sharing an interval original, `balance` reports the frozen duration once
and the sum of all filed elapsed credits. The latter splits into the distinct duration
outside the freeze and the duplicate duration. Separate allowances keep their own
grounds and are excluded from these totals. With no papers or conflicting interval
originals, `balance` is `null`.

### Compare values filed with a historical ruling

Use `archive.mjs compare-filed-readings ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST --sha256 LEDGER_SHA256`.
The archive resolves the score authority from the rule edition pinned by the issued ruling.
It reads the documentary effects for the specified entry and original. It returns the
filed values, their provenance and whether they agree. Exit status 2 calls for review,
including when the designated source is missing, no comparison source was filed,
or the filed profiles or units differ.

When the rule designates a native calculation, the report includes its adopted
`calculationBundleDigest`. A designated reading that cites a different profile
returns `DESIGNATED_PROFILE_MISMATCH` and exit status 2, even when the values agree.

Attach each `FiledResultReading` as `application/vnd.saika.filed-result-reading+json`.
Give its `entryId`, original `sourceDigest`, reported `method`, evaluation
`profileDigest`, `unit` and decimal-string `value`. Include the reading, original and
profile documents in the original case receipt or an `EVIDENCE` submission included in the frozen case. Cite the reading in the manual decision.
The archive reports each value in its submitted unit.

### Reproduce an assessment of an archived numerical return

For a closed case with a current decision, use
`archive.mjs export-observation-assessment ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST NEW_DIRECTORY --sha256 LEDGER_SHA256`.
The archive writes `report/assessment.json` with the original observation, the rule and
engine digests, the accepted integer or tenths value and the filed comparison readings.
Keep the independently recorded ledger digest with the report.

For a rule that designates the device return, `calculationBundleDigest` identifies
an `application/vnd.saika.archived-display-policy+json` exhibit with
`format: "saika-archived-display-policy-v1"`, the adopted `ruleRef`, `deviceId`,
`outputRevision`, `originSourceId`, `streamId`, `sourceGeneration`, `unit`, and a
PEM-encoded P-256 `publicKey`. File the policy, capture envelope and original bytes
with the readings in the frozen case.

Supply the digest of the original `CaptureRecord` exhibit
(`application/vnd.saika.capture-record+json`). Its `recordKind` is `MEASUREMENT`
and its `payloadSchema` is `saika.archived-display-return.v1`. The envelope data
names the original file by `originalDigest` and carries its base64 DER ECDSA/SHA-256
`signature` over the exact filed bytes. The original JSON exhibit
(`application/vnd.saika.archived-display-return+json`) gives `workspaceId`, `meetId`,
`entryId`, `observationId`, the five source identifiers in the policy,
`bindingSegmentId`, `captureSeq`, `unit` and the original `displayValue` string.
Use exactly one decimal place for tenths and integral digits for whole points or hits.
When the rule designates the device return, any transcription of that return must
match the derived value, unit and adopted policy. The signed original alone suffices
when the ruling contains no separate transcription.

For a `NATIVE_VERIFIED` ruling, file a consistent `FiledResultReading` for this
entry and capture, in tenths of a point, with the adopted policy as its profile.
The assessment checks the archived interpretation and selects the filed calculation.
It preserves the device value in `reported`. The policy uses
`application/vnd.saika.archived-calculation-policy+json` and
`format: "saika-archived-calculation-policy-v1"`. In addition to the display
policy fields, include the following evidence in the frozen case.

- The policy and signed original declare `coordinateUnit` (`MICROMETRE` or
  `TENTH_MM`) and `axes` (`RIGHT_UP` or `RIGHT_DOWN`). The original gives the
  integer pair `position`. The capture data records `interpretedMicrometres`
  in the right/up convention used for the filed calculation.
- The policy pins the publisher's reference file by `fixtureDigest` and
  `fixtureSignature`, using the same signature format and public key as the original.
  File it as `application/vnd.saika.archive-coordinate-fixture+json`. It identifies
  the same `deviceId`, `outputRevision`, `sourceGeneration`, coordinate unit and axes,
  with `capability: "ARCHIVED_COORDINATES"`. Its `samples` pair each `encoded`
  value with its `expectedMicrometres`. All pairs must agree and cover all four
  quadrants. Invalid or missing evidence prevents export of the assessment.

If the adopted rule limits the observation time, include an `observationDeadline`
in the policy with a UTC `fixedAt`, a `boundary` (`INCLUSIVE`, `EXCLUSIVE` or
`OFFICIAL_REVIEW`), and UUIDs for the adopted `clockModelId` and `clockEpoch`.
The signed original supplies `observedTime` with the same two identifiers, a UTC
`occurredAt` and an `uncertaintyMs` counter string giving the error in either
direction. The archive compares the entire interval with the cutoff. It accepts
fully timely observations, excludes fully late ones, and holds uncertain times or
incompatible clock references for official review. The `OFFICIAL_REVIEW` boundary
holds every observation. Excluded and held observations retain the original return
and have a null assessed score.

### Review filed equipment assessments

To inspect the filed assessment of one equipment or software edition, run
`archive.mjs assessment-papers ARCHIVE CASE_ID SUBJECT_DIGEST --sha256 LEDGER_SHA256`.
Use the SHA-256 of the assessed edition, with the `sha256:` prefix. The report lists
communication, interpretation, sensor inspection, calibration, physical inspection
and event approval independently. A software report leaves any undocumented category
marked `NO_REPORT`.
It includes only the original receipt and party submissions in the specified case.
For each finding, attach a `FiledAssessmentPaper` as
`application/vnd.saika.assessment-paper+json` and its supporting original under the
same filing account and scope. Cite both digests as `DOCUMENT` in that filing.
The paper contains `subjectDigest`, `category`, `finding`, `sourceDigest` and
`examinedAt`. A reported finding identifies its source and filing account.
A missing report yields `NO_REPORT`. Differing findings retain all cited reports.

### Record a decision on a filed team roster

Export the filed roster request from Director. Open an `ELIGIBILITY` case for the event with
the Director request ID as the source receipt number. Attach the exact export as a `DOCUMENT`
when filing or as an evidence submission included in the frozen case. The export identifies
the submitted and proposed members, composition revision and original result credits.

When the event uses the central registration time for a fixed deadline, the adopted authority
policy can specify an `officeRosterRule` with the cited `ruleRef`, `deadlinePolicyId`,
`filingClock: CENTRAL_RECEIPT_ENTRY` and `amendments: PROSPECTIVE_ONLY`. The authorized official
files a manual decision with `officeRosterChange`, naming the request, document digest, event,
team and base revision. An approval advances the paper composition by one revision for
prospective use. A denial or a return for review retains the submitted revision. Issue an
individual finding on a late filing. Unresolved timing, an unrelated source or a stale base
prevents prospective approval.

After the required notices have been received and the officer has reconciled the decision,
use `archive.mjs roster-history ARCHIVE EVENT_ID TEAM_ID --sha256 LEDGER_SHA256`. The history
identifies the deciding authority, deadline, central filing time, original members, resulting
members and previously credited result IDs and teams. It retains denied requests alongside
the approved revisions. An empty history or a decision under review returns status 2.

The clerk who filed the eligibility case can obtain its reconciled ruling receipt at
`GET /api/v3/resources/cases/{caseId}/roster-ruling`. A case without a confirmed roster
disposition returns `null`. The receipt identifies the reviewed document, decision, scope and
revision. Director uses a current approval to file the next local roster for future applications.

### Review the papers affected by a disqualification

File a separate `RecordCaseReceipt` for each affected paper. The optional `eligibilityReview`
identifies the issued `decisionId`, `decisionRevision`, canonical wire `decisionDigest`,
and the disqualified `entryId`. Use `INDIVIDUAL_STANDINGS`, `TEAM_STANDINGS`, or
`SELECTION_LIST` for `recordKind`. Attach the cited edition as a `DOCUMENT` in `evidenceRefs`
and use its byte SHA-256 for `documentDigest`. Preserve the source even when a filing is disputed.

```sh
node packages/saika-node/src/archive.mjs eligibility-reviews BACKUP DECISION_ID ENTRY_ID --sha256 BACKUP_SHA256
```

The private report identifies the deciding authority, adopted rules, scope and evidence cut.
It lists the receipts and their archived lifecycle, including disputed references and missing
originals. Exit code 2 requests review when a paper lacks a verified filing, a cited source
differs, or the source decision or the specified disqualification is under review or stayed.
A complete set records receipt of the three papers. Each case retains its own disposition.

For a correction to a registered entry category, file the old and revised registration
papers as separate JSON documents. Each `FiledEntryCategory` contains the same
`eventId` and `entryId`, a positive decimal-string `revision`, and a `category` of
`COMPETING`, `RPO`, `MQS` or `OOC`. Supply `ageGroup` and `affiliation` as text
or `null` when absent. The revised paper must have a later revision and identify an
actual change. Keep the papers with the eligibility receipt or in its frozen party evidence.

Under an adopted eligibility policy with an `entryCategoryRule`, the appointed official
cites that rule and both document hashes in the manual decision.
`entryCategoryCorrection` identifies the event, entry, `originalDigest` and
`revisedDigest`. Serve the required recipients, then attach the approved revised paper
to the manual application receipt. The archive report shows both editions and the fields
that changed. File the individual standings, team standings and selection papers with
the same decision reference as above. Each subsequent eligibility decision must cite
its own paper. The report shows its findings, disposition, authority and evidence cut.
`PAPER_REVIEWS_CONFIRMED` means the archived decisions on all three documents have been
served and their applications confirmed. A pending or disputed review returns exit code 2.

## Exchange venue case registers

An ACTIVE Node can replicate case register revisions to enrolled venues in the same
meet over MQTT 5 with mutual TLS. Configure the source and receiver identities,
approved directions, broker ACLs and signing keys, then inspect the durable positions
with `venue:status`. See the [venue exchange setup and wire profile](./venue-exchange.md).

## Development

Run the package scripts from the repository root, for example
`npm test --workspace=@sasakiuri/saika-node`, so the pinned Node.js 24 is used.

- `test` runs the `node:test` suites; `test:coverage` also enforces the line,
  branch and function coverage thresholds of `src`.
- `lint` runs ESLint with the shared configuration and checks Prettier formatting;
  `fix` applies their fixes.
- `typecheck` checks the JavaScript files that start with `// @ts-check` against the
  protocol's generated wire types (`tsconfig.json`, not strict). Add the comment to
  a file once it passes.
- `depcruise` checks the import directions between the source layers (see
  "Source layout").
- `src/app/roles.mjs` associates each permission with its assignment, commands and readable
  resources. `src/app/grant-terms.mjs` validates the assignment at enrollment and on each request.
  `src/http/routes.mjs` lists the HTTP routes in matching order, and `src/app/composition.mjs`
  builds the stores with their collaborators.
  `tests/roles.test.mjs` and `tests/routes.test.mjs` check them against the
  protocol registries and the OpenAPI contract.
- HTTP tests start their own Node with `startTestNode` from
  `tests/support/node-harness.mjs`, which also provides the HTTPS client and office
  client enrollments. `meetingWorld` (`tests/support/meeting-world.mjs`) adds an
  appointed official, a routing policy, a procedure bundle and a confirmed rule
  edition. Procedure scenarios use `procedureOffice` (`tests/support/procedure-office.mjs`):
  a `NodeStore` in the test process with principals built from grant terms, helpers to
  adopt policies, file cases and run a decision from routing to closure, and refusals
  reported as the HTTP status and problem code. Both kinds of scenarios use
  `tests/support/procedure-fixtures.mjs` for approval and rule adoption data. The
  scenarios select their own policies and appointment powers. In `tests/support/issued-meet.mjs`,
  `resultOffice` provides venue submissions, candidate approval and publication.
  Use `selectionMeet` for archives that also require withdrawal rulings and team selections.
  Work directories are created under the repository's `.local/`, or under
  `SAIKA_TEST_WORKDIR` when it is set.
- Command-line tools run their `main` through `runCli` (`src/app/cli.mjs`), which
  prints a failure as one line and exits with code 1. A desk whose first argument
  names an action keeps one action table: each action's options for `readAction`,
  which refuses any other command line with the desk's usage line, and its handler.
  `receipt-evidence.mjs` also derives its parser options from its action table.
  It keeps its own argument checks because only `clock-interval` rejects every
  extra known option.
  A desk reads a reviewed command file with `readReviewedCommand` and checks its
  operation and workspace with `reviewedFor` (`src/client/office-client.mjs`).
- Signed statements sign and verify detached Ed25519 signatures with
  `src/records/evidence/signed-statement.mjs`. Each statement keeps its own frame
  and signature encoding, and states whether it reads signature text exactly or as
  `Buffer.from` decodes it. A new statement reads it exactly.

### Source layout

The top of `src/` holds the entry points: the command-line tools operators start by
path, the worker and browser scripts, the self-hashed files (see below) and the
modules those files import by relative path, such as `wire.mjs`,
`procedure-validation.mjs`, `authority-registry.mjs` and `rule-manifest.mjs`. These
paths do not change. The library modules are in layers:

- `ledger/`: the ledger file format and schema, transactions, location and writer
  lease.
- `records/<area>/`: stores, procedures and archive readers by area (`cases`,
  `evidence`, `authority`, `procedures`, `archive`, `results`, `office`, `personal`
  and `replay`). Personal profiles, simulator registration and original records
  live in `records/personal/`. `venue-sync/` holds the venue exchange.
  Its `wire.mjs` maps each frame kind to the v3 definition of its body. A batch
  carries individual record frames on a single directed topic.
- `app/`: the roles registry, store composition, `NodeStore`, the configuration and
  request identity. `app/solo.mjs` starts the personal service and handles inbox delivery and retries.
- `http/`: the HTTPS server and its ordered route table. Routes decide when to call the parsers in
  `queries.mjs` so that access, path and query errors keep their precedence. Routes check access
  again after reading a command or upload. Keep request limits and byte-range validation with
  the body readers and response writers in `messages.mjs`.
- `client/`: the office client used by the desk tools, including the step that
  attaches a desk's local original (`office-upload.mjs` `attachOriginal`) and the
  publication status checks (`publication-checks.mjs`).

The archive tool `archive.mjs` defines its commands, shared options and ordered
checks for command-specific options. Archives themselves
(create, inspect, verify, restore) are `records/archive/archive-snapshot.mjs`, and each
check of a verified archive is a reader module in `records/archive/` that runs on the
snapshot `inspectArchive` opened. The header of each archive reader says whether it also
runs on the live ledger inside a command. `records/results/result-renderers.mjs`
selects the frozen result renderers and reads stored candidate chunks.
`records/results/printed-results.mjs` reads printed editions and qualification tables.
`director-publication-source.mjs` and `native-publication-reader.mjs` read issued
publications from a registered Director database and from this ledger.
`ledger/private-directory.mjs` publishes private output directories. The score replay
store is `records/replay/score-replay-store.mjs`; `score-replay.mjs` and
`score-replay-desk.mjs` open it.

`.dependency-cruiser.cjs` enforces the directions: the ledger and the office client
import no other layer, records import neither `app/` nor `http/`, HTTP reaches
records through `app/`, and library modules import no command-line tool. Case
records import neither procedures nor archive readers, so the filed paper readers
that both use are in `records/cases/`. Procedures read archived records only through
`archive-issued-decision`, `archive-publication`, `archive-selection` and
`archive-selection-withdrawal`, and archive readers do not import procedures. When a
module moves, update the imports that name it instead of leaving a re-exporting file.

### Procedure modules

`src/records/procedures/deliberation.mjs` is the procedure store the roles registry
calls for every procedure-official command and read. The other modules of that folder
receive the store and use its ledger, collaborators, owner identity and clock:

- `procedure-operations.mjs` has one entry per command: when it runs (after the shared
  case checks for routing, disposition or a hearing), how a payload without a case ID
  finds its case, and its handler. The command name determines the handler's command and
  payload types. The roles registry lists the procedure official's commands from it.
- `procedure-functions.mjs` states for each procedure function the policy methods,
  the appeal reviews and the reads it allows; `procedure-mandates.mjs` checks an
  official's appointments against it and `procedure-context.mjs` builds the checked
  context of a command or read.
- `decision-effects.mjs` has one entry per decision effect for issuance (whether the
  targets are still current), the outbox, application and closure. An entry whose
  application is a register entry of the decided case states its register. Drafting
  checks the kinds in `proposals.mjs` in a fixed order, which decides the refusal a
  proposal receives.
- `paper-extensions.mjs` lists the papers a manual outcome's effect can carry, in the
  order their checks run: the refusal of an external decision, the draft check, the
  checks at issuance and application, and the notice code of a paper served on the
  parties. An effect carries at most one exclusive paper; each exclusive paper's check
  refuses the others.
- `src/records/cases/procedure-records.mjs` owns the procedure tables: record heads and
  versions, the next version, the decision status, procedure commands and the case
  revisions procedures add. Its `publicProcedureKinds` table specifies which versions
  can be read and how stored records are checked. It also defines which case closures
  have a decision, for appeals, result reviews and archive closeout.
- `entry-decision-application.mjs` applies local signed entry orders and checks
  reported applications. The venue submission and its receipt share a transaction.

To add a procedure command, add its protocol declaration, an entry in
`procedure-operations.mjs` and, for a new procedure function, its rules in
`procedure-functions.mjs`. To apply a new effect kind, add its entry to
`decision-effects.mjs`, its owner binding to `records/authority/effect-owners.mjs`
and its draft check to `proposals.mjs`. To add a paper of a manual outcome, add its
entry to `paper-extensions.mjs` at the position where its draft check runs.

### Ledger schema

`src/ledger/schema.mjs` declares the ledger format. Its migrations
(`src/ledger/migrations/`) are numbered from 1, and the ledger's SQLite
`user_version` records the last one applied. A Node that opens a ledger for writing
applies the pending migrations in the same transaction as the stores'
initialization; it refuses a ledger of a later version. Read-only modes, archives and
the command-line readers accept every earlier version. Tables that only some ledgers
use, such as the venue exchange or a personal ledger's captures, are sections of the
catalog that the feature creates when it is first configured.

To change the ledger format, add the next numbered migration and register it in
`schema.mjs`, append its version, name, file and SHA-256 to
`tests/ledger-migrations.json`, and refresh the schema snapshot
(`tests/ledger-schema.test.mjs`). Never edit a published migration. A migration may
import only Node.js built-ins and `@sasakiuri/saika-protocol/v3-node/wire-digest`. A
migration that changes a section's table applies only where the table exists, and the
section's statement changes with it.

### Self-hashed source files

Seven modules are identified by the SHA-256 of their own source bytes. Formatting, import
order, comments and type-check directives all change those bytes.

- `src/venue-bulletin.mjs`, `src/qualification-standings.mjs` and
  `src/preliminary-standings.mjs` are the renderers of result documents. Reservations and
  issued editions store their digest, and rendering, certification and
  `archive.mjs verify --publication` compare it. Do not change a single byte. Keep the
  paths of the modules they import (`./wire.mjs`, `./procedure-validation.mjs`,
  `./qualification-standings.mjs`) and the names they import from them.
- `src/archived-result-inputs.mjs`, `src/archive-map-worker.mjs` and
  `src/archive-scope-review.mjs` form the decoder digest, and
  `src/archive-observation-assessment.mjs` the assessment engine digest. New records
  carry these digests as provenance only. Leave them unchanged unless a change needs it,
  and then state in the commit that new records carry a new digest.

`tests/self-hashed-sources.test.mjs` pins all seven. Prettier (`.prettierignore`) and ESLint
(`eslint.config.mjs`) skip them, and they never opt in to type checking.
