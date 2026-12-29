<!-- SPDX-License-Identifier: Apache-2.0 -->

# Saika Vista

Saika Vista displays targets, scores and standings for spectators. One operator PC configures monitors on local and remote Vista PCs. Lane supplies targets and scores; Director also supplies standings and publication status. Competition controls and adjudication stay in Lane and Director.

## Run and package

From the repository root, install the pinned Node.js and npm versions from `package.json`, then:

```sh
npm ci
npm run dev --workspace=@sasakiuri/saika-vista
npm run build --workspace=@sasakiuri/saika-vista
npm run test --workspace=@sasakiuri/saika-vista
npm run test:e2e --workspace=@sasakiuri/saika-vista
```

Build installers on the respective OS with `build:win` or `build:linux`. The packaged application includes its renderer, runtime, fonts supplied by the operating system, and third-party license notices. It does not download application assets or require an internet account at venue startup. Use an operating system with Japanese fonts installed when displaying Japanese athlete names.

The application uses the same Electron version as Lane and Director. The installation targets are Windows 10/11 x64 and Ubuntu 22.04+ x64 desktop. Before deployment, run native CI and venue acceptance checks on the target OS, monitors, graphics drivers, and network.

## Set up a venue

1. On the source PC, open **Settings → Vista**. In Lane, choose **Enable sharing**. In Director, select **Enable Vista sharing** and choose **Apply Vista settings**. When Director requires operator sign-in, sign in as an administrator first. Read the endpoint and pairing secret on that PC. Start a standard individual qualification or final in air rifle, air pistol, beam rifle or beam pistol.
2. In Vista, open **Data sources**. Use **Discover devices** and select the source. Enter the endpoint manually if discovery is unavailable, such as across subnets. Enter the source PC's secret in **Pairing secret** and choose **Connect source**.
3. In **Screens**, add a screen on the intended monitor, choose its source and competition/session, then select fixed lanes or Director athletes. Edit the draft and choose **Apply to screen**. Vista asks before discarding unapplied edits when switching screens or closing the editor. **Ranking** and **Final** require a single Director subject. Multiple Lane subjects can share a target grid.
4. **Settings saved on display PC** confirms that the settings were saved. **Audience window rendered** and **Standby rendered** report what the app rendered. Open **Settings and rendering** for the revision. Choose **Identify** and have someone at the monitor confirm the screen name and that the image is visible. **Data reception** shows source freshness.
5. For additional PCs, install and start Vista there. Open **Display PCs → Control this PC from another Vista** to read that PC's endpoint and secret, then use **Connect another display PC** on the operator PC. Each physical monitor has its own configuration. When reconnecting, Vista waits for pending settings and display data to finish sending to that PC before registering it again. A PC has one registered controller; release it from the controller or revoke control locally before transferring ownership. A managed display PC cannot manage other PCs. Disconnect an operator PC's display PCs before registering it under another controller.

Sharing uses application-encrypted HTTP over the venue LAN. Lane listens on TCP 45831. Director defaults to TCP 45832, which you can change in **Network port**. Vista saves its initially allocated TCP port for subsequent launches. Device discovery uses IPv4 multicast `239.255.83.37:45837` with a local-link TTL. Permit these connections through the host firewall on the venue network. No MQTT broker or separately installed communication service is required for Lane-only display.

Keep device clocks within 30 seconds of each other, including on an offline LAN. The authenticated transport rejects expired requests; its clock synchronization message means the PCs' clocks should be synchronized before retrying. Countdown displays apply their own stricter confirmation checks.

## Operating screens

The operator and audience screens use a dark theme, consistent with Lane and Director, regardless of the operating system's appearance setting.

- Choose target grids, athlete focus, Director standings or final summaries. Page density, fixed/automatic paging, page duration, zoom and shot filters are independent per screen. Shot filters operate within the participant's current sighting, match or shoot-off mode and preserve competition totals. Target cards and ranking rows scale to fit the screen; choose fewer positions for larger text and targets. The density limit applies to one page, not the total number of lanes or monitors.
- The header follows the visible page. When a page combines different subjects, it shows the screen name and **Multiple sessions**. Check individual clocks on the target cards.
- Open **Target appearance** in the screen editor for zoom and shot filters, and **Startup and standby** for automatic opening and standby settings. Screen rows identify the assigned monitor; use the search field to find a screen or PC.
- Final shows target cards for live or reference standings. For competition results, it shows the complete result scope with Director's result names, scores, places and classifications, together with the supplied publication state. Lane and athlete selections stay saved for target views; they do not filter result rows. Page counts and density follow the displayed result rows.
- New screens default to **Standby**. The audience sees the standby state and screen name while acquisition and storage continue. Use **Resume display** to show the selected subjects. If you have selected any subjects, the operator or display PC must have current data or a saved finished result for at least one of them. A source's next session never silently replaces the selected competition.
- A label belongs to its selected subject. It does not change registered athlete information. Select specific lane IDs to keep vacant/disconnected positions in a fixed layout; athlete tracking follows Director's confirmed assignments.
- Targets use the provider's stored definition and millimetre coordinates. Missing coordinates are not plotted at the center. The dashed locator is a visibility aid, distinct from the supplied shot diameter. Scores, classifications, rankings and publication state are supplied by the source.
- Match totals remain identified during sighting and shoot-off fire. Current sighting and shoot-off series sums are shown as unavailable when the source only supplies match series totals.
- Saved, incomplete and stale data are marked on screen. Previously official results need confirmation from the source before they can be shown as currently official. A clock reaching zero does not end a competition or certify a result.

## Startup and recovery

Enable **Open this audience screen automatically when Vista starts** for each monitor and **Start Vista at login on this PC** in Display PCs. Windows uses the operating system's login-item facility. Linux installs a per-user XDG autostart entry; the desktop session must support it. Login startup is available in packaged builds. OS login and machine power-on remain outside Vista. Active audience windows request prevention of display sleep; confirm monitor firmware, screen-lock and desktop power policy at the venue.

When saved login startup is enabled, each launch registers the current application path again, including the new AppImage path after an update. A registration failure appears in the operator window while audience restoration and data reception continue. Resolve the operating system error and retry the setting in **Display PCs → This PC**.

When the primary monitor restores an audience screen, Vista keeps the operator window closed so it cannot cover that display. A managed display PC keeps accepting its controller's connections even when all windows are closed, so screens can be added again remotely. Launch Vista again to open the operator window when settings need attention; use the application menu's Quit action to stop Vista on that PC. Quitting also stops incoming connections if you are revoking control.

Vista saves settings, pairing and selected display data in `vista.json` in the application's data directory. Back up this directory with Vista stopped; it contains pairing secrets and athlete data.

Vista records unexpected main-process failures, failed starts and window loading errors with a timestamp in `logs/error.log` in the same directory. If an audience screen stops responding during startup, reopen it from the operator window. Loading errors can include local paths and screen IDs in the log. A stack trace may span several lines. Before the next write, a log over 5 MiB moves to `logs/error.1.log`. Restrict this directory to the display PC account. Vista skips logging if the destination is a link. Remove sensitive details from excerpts before sharing them.

If `vista.json` cannot be replaced, Vista keeps the previous data and tries to restore any changed login startup setting. If that restoration fails, check the operating system setting as directed by the error message. If Vista reports **Storage unconfirmed** or **Save not confirmed** after replacing the file, the new settings remain in use. Resolve the storage problem and save again before restarting.

An unsupported file version, invalid settings or unreadable JSON prevents startup and leaves the file intact.

If a catalog refresh fails, **Data sources** shows the source as **Offline**. You can still select subjects from its last valid catalog. After a restart, Vista uses the catalog saved at registration until the source responds.

If a saved competition or session is invalid, Vista identifies it in the operator view while other displays remain usable. New valid data can restore that display, including after an unsupported snapshot version; the invalid original stays in the file. Unidentifiable entries continue to show an error by entry number. Invalid network updates are rejected without saving them, and the preceding valid data stays on screen.

After restart, saved data stays unconfirmed until its source responds for that competition or session. Standby also survives restart. Replacing or disconnecting a monitor closes its audience window; assign the replacement in Audience screens. If a screen set to open at startup cannot open, for example because its monitor is missing, the operator window reports it until that screen opens or is removed. For offline PCs, Vista shows the requested settings and the last confirmed settings separately. Removing a remote PC requires its response; if the old controller is unavailable, revoke control on the display PC.

A rejected screen setting retains its preceding applied selection and reports the error on that screen. Other screens on the same PC continue receiving updates and accepting settings.

After restoring a backup, the display PC may have a newer revision or different settings at the same revision. Vista reports the conflict and leaves the audience screen unchanged. Review the requested settings, including standby, then choose **Apply to screen** to send a revision newer than both copies. The screen list's standby control is unavailable until the conflict is resolved.

Use **Revoke remote controller** on the display PC, then pair the replacement operator with the new secret. Requests from the old controller are rejected, including delayed settings changes.

If the display PC cannot finish saving a disconnection, fix the reported storage error and choose **Display PCs → Retry release** there. Local screen changes and new pairing stay unavailable until the release completes. Use the new pairing secret to reconnect.

## Application updates

Open **Display PCs → This PC → Application updates** to check the installed version and choose **Check for updates**. Installed releases also check at startup and download available updates when internet access is available. Choose **Restart and install** when the download is ready, then confirm the restart. Normal application shutdown does not install an update.

Save edits and stop audience operations before installing. Restarting closes this PC's audience windows and interrupts its display connections. Update each PC locally, including managed display PCs, to the same release. Development builds do not support updates. Retry a failed check after restoring internet access; an installation failure after shutdown displays an error and restarts the application.

## Validation scope

Run Electron automation with the development build. The release executable disables the Node.js inspector,
which Playwright needs to control the main process. Use `VISTA_E2E_EXECUTABLE` only with a diagnostic build that
supports the inspector. Keep the release settings enabled when packaging for a venue.

The fixtures in `tests/vista-v1.json` pin saved documents, screen requests and frames from v0.4.3. Automated tests cover source and display PC communication, access control, data updates and recovery, screen settings, target rendering, paging and publication labels. Electron end-to-end tests check source connections, audience windows and display confirmation, standby, shutdown during window loading and offline restart.

The [100-lane, 12-hour venue test](../saika-docs/vista/REQUIREMENTS.md) remains pending and requires representative PCs, network links, and monitors. See [Vista display data](../../ARCHITECTURE.md#vista-display-data) for acquisition and storage.
