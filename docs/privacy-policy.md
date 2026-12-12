# Statocyst Privacy Policy

Effective date: `<DATE BEFORE PUBLISHING>`
Developer: Hopeful Aspirations Industries
Contact: `<CONTACT EMAIL>`

Statocyst is a local-first music and podcast player. In plain terms: it plays audio files stored
on your device, and — if you choose — media from a Jellyfin server that you run or have access to.
“Local-first” means the library list, queue, favorites, listening history and settings live on
your device. Signing in to a Statocyst account is optional.

Jellyfin is separate, free, open-source media-server software that you (or someone you trust)
run on your own hardware. This policy covers the Statocyst app, not your server. If you run a
Jellyfin server, its operator is responsible for that server’s privacy and security.

This policy explains what the app handles.

## What stays on your device
- Your library index, queue, favorites, listening history and settings.
- Audio you download for offline listening and the rolling playback cache.
- Your Jellyfin server address, username and access token. Your password is sent to your server
  once to sign in and is not stored by the app.

While signed out, playlists also stay on your device.

## What the app sends over the network
1. **Your Jellyfin server.** When you connect a server, the app sends your sign-in details and
   requests for your library, artwork and audio to the address you entered, and to nowhere else.
   Use an HTTPS address; unencrypted connections are only allowed to the device itself.
2. **Artwork lookup (optional, off by default).** If you turn it on in Settings, the names of
   albums and artists in your library are sent to MusicBrainz and the Cover Art Archive, and image
   requests go to Wikidata and Wikimedia Commons, to find cover and artist pictures. Nothing else
   about you or your library is sent. These services have their own privacy policies.
3. **Statocyst account.** Signing in from Settings automatically copies your existing playlists
   to your account and syncs changes across signed-in devices. The account service stores playlist
   names, IDs, creation times and ordered track identifiers derived from local IDs, Jellyfin IDs
   and recording details. Playlist sync sends no audio, file paths or Jellyfin credentials.
   It works without a relay subscription.

## Permissions
- Notifications: media and download controls.
- Foreground services: keep music playing and downloads running while the app is in the background.
- Network, wake and Wi-Fi locks: stream without interruption.
- The app does not request access to your location, contacts, microphone, camera or shared storage.
  Files and folders are opened only through the system file picker, and only the ones you choose.

## Diagnostics
Settings can create a support bundle on your device. It excludes your access token, password and
listening history. It is not uploaded; it only leaves the device if you share it yourself.

## Backups
The app opts out of Android cloud backup and device transfer, so your server details and library
are not copied elsewhere. After restoring a phone, sign in again.

## Your choices and deletion
To remove a synced playlist from your account, delete it while signed in and let the change
sync. Signing out hides account playlists and stops sync. Clearing app storage or uninstalling
removes the local cache and any unsynced edits. Your account copy remains available on sign-in.

## Children
Statocyst is not directed at children under 13 and does not knowingly collect their data.

## Changes
Changes to this policy will be published at this address with a new effective date.
