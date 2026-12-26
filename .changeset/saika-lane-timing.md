---
"@sasakiuri/saika-lane": minor
---

Store reviewed software inventory originals in SQLite with migration 022. The settings file keeps the latest digest for each profile. Earlier experimental originals in settings are no longer read. Packaged builds no longer register the direct shot recording command.

Record startup and main-process failures in `logs/error.log`. Prevent starts under a safety stop and disable MQTT settings submission without a Lane ID. Protect a replacement clock against late expiration, reject a scheduled resume cancelled by a safety stop and clear a pending resume before publishing an expired stage. Avoid counting elapsed time twice on a repeated start. Keep keyboard focus on visible controls when a settings section is collapsed.

After a manual MQTT disconnect, replay missed shots only when the broker URL, Lane ID, competition and session match. Preserve the start of a failed replay across a manual disconnect. Stop an in-flight replay when the connection changes.

Restore the shot mode used for recording after a restart. Print each target with the face and gauge used for its shots, including while a reserve transfer is pending.

Cancel pending Director operations when a Lane leaves its competition. Require a new port selection after the selected USB port disappears. Close print previews when quitting Lane. Accept mixed case and surrounding spaces in the command pause setting.
