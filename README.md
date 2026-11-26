# Wuthering Waves Discord Rich Presence

A Windows companion that shows your in-game area, Union Level, active Resonator, and elapsed play time while Wuthering Waves is running. During a story cutscene it shows “Watching a cutscene: A Bouquet for Tomorrow” or the title of the current quest when available.

[Download the Windows x64 installer](https://github.com/jmantheitguy/New-Wuthering-Waves-Discord-RPC/releases/latest)

## Setup

1. Open Discord desktop. In **User Settings → Activity Privacy**, enable activity sharing if you want other people to see it.
2. Run the Windows x64 installer, then open **WuWa Presence** from the Start menu. If you're using the portable folder, open `WuWaPresence.exe` or double-click `Start.cmd`. Closing the preview leaves the companion running in the notification area. Use **Quit** from the tray menu to stop it.

The installer bundles Node.js. The portable edition uses your installed copy of Node.js 24 or later. The Discord Application ID is built in and works with each player's own Discord desktop session.

## Tray controls

- **Activity preview** shows the last activity Discord acknowledged. Click the tray icon or open the companion again to show it.
- **Pause sharing** clears the companion's activity until you resume. Discord can still show its own game detection.
- **Spoiler mode** hides quest titles and map names while preserving your Union Level, active Resonator, and play time.
- **Start with Windows** is off by default. Toggle it in the tray menu to launch quietly when you sign in.
- **Copy diagnostics** copies the connection status, game version, catalog revision, and map IDs to your clipboard.

The installed app keeps preferences and map data under `%LOCALAPPDATA%\WuWaPresence`. The portable edition keeps them beside the launcher. You can remove the installed companion through Windows **Settings → Apps**. Uninstalling leaves your preferences and downloaded map catalogs in place for future installations.

## Preview and options

Open PowerShell in the application folder and run the following command while in the game world. It prints the resolved details locally without connecting to Discord or creating a configuration file.

```powershell
.\Start.cmd --preview
```

For optional settings, create or edit `config.json` in the preferences folder and restart the companion. `gameDirectory` is an absolute path to your game installation if automatic detection misses it. `largeImage` can be a public image URL or an asset key from **Rich Presence → Art Assets** in the Discord Developer Portal. `playerUid` is a local account selector when the level cache has more than one account. Only the display fields and elapsed time go to Discord.

## How updates work

The companion reads `Client.log` for area changes and active Resonator events. It gets the Union Level from the game's local account cache, so the level updates after the game refreshes that cache. The game log and database are opened read-only.

The companion polls every five seconds and sends updates when the visible activity changes. It looks up the most specific available name from the current area, instance or world scene, then checks the map ID and path. When a map file has several possible names, it uses a general location label until an exact area or scene is available. A recognized story instance shows its quest and, when available, its location.

When the game creates a new log, the companion switches to it automatically. On startup it replays the backups retained for the running game session, so it can recover the current location even when the newest log has no map change yet.

The companion reads the game version from the log and includes offline map catalogs for every release from 1.0 through 3.8. The local diagnostic preview shows the detected version, catalog revision, and area, instance, and map IDs. If an older log lacks a version header, set `"gameVersion": "1.0"` (or the corresponding release) in the companion's config.

The companion checks [the versioned community archive](https://github.com/Arikatsu/WutheringWaves_Data/branches) for the installed release in the background. New and updated map tables are cached in the preferences folder and applied while it runs. If the release tables are unavailable, it uses its local catalog or a general location label and retries later. Set `"autoUpdateMaps": false` for offline use. The update requests use only the game version and public revision, and `--preview` uses local data.

## Application updates

The installed companion checks GitHub Releases once at startup. When it finds a newer release, it verifies the publisher signature and the installer checksum, updates in place, and reopens in the tray. Your preferences are kept. Set `"autoUpdateApplication": false` to turn off application updates. Map catalog updates have their own setting.

## Publishing a release

On Windows, use PowerShell 7, the NSIS compiler, and a signed Node.js Windows x64 distribution extracted with its `LICENSE`. Build on the Windows account that owns the project's publisher key.

```powershell
.\Build-Installer.ps1 -Version 1.2.0 -MakeNsis 'C:\path\makensis.exe' -NodeDistribution 'C:\path\node-win-x64'
gh release create v1.2.0 .\dist\WuWaPresence-Setup-1.2.0-x64.exe .\dist\wuwa-update.json --title "WuWa Presence 1.2.0" --generate-notes
```

The version must increase for each release. Upload both files to the same stable GitHub release. The build uses the primary key from the publisher's Windows key store to sign the update manifest.

### Recovering the update signer

Releases with the enrolled recovery public key can also validate manifests signed by the recovery key. Keep the encrypted `.pk8` file on separate backup storage and its passphrase somewhere you can access independently. The private key belongs outside GitHub and outside the installer.

If the primary Windows key is unavailable, run `Build-Installer.ps1` with `-RecoveryKeyFile 'F:\path\recovery.pk8'`. It prompts locally for the passphrase. Installations that still trust only the primary key must first install a release that enrolled the recovery key, such as v1.2.0.

### Windows code signing

For a trusted certificate in the Windows certificate store, pass `-SignTool` and `-CertificateThumbprint` to `Build-Installer.ps1`. Add `-MachineCertificate` if the certificate is in the Local Machine store. For [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations), pass `-SignTool`, `-ArtifactSigningDlib`, and `-ArtifactSigningMetadata` after configuring a trusted certificate profile.

The build signs the tray executable before packaging, signs and verifies Setup afterward, then generates the update manifest from the final installer. If you sign Setup separately, rerun `New-UpdateManifest.ps1` on the signed file before publishing.

The name lookup uses [Arikatsu’s 3.8 data tables](https://github.com/Arikatsu/WutheringWaves_Data/tree/a96f6c6e87717d528a340de37374d9fc5a5ba563). The log format is documented in the [WuWa Tracker importer](https://github.com/wuwatracker/wuwatracker/blob/main/import.ps1). Discord communication uses its [local RPC protocol](https://docs.discord.com/developers/topics/rpc).
