# Desktop candidates

From the repository root on Linux x64 with Node 24, npm, Bash, GNU make,
a C/C++ toolchain, patch, pkg-config, curl, tar, gzip and xz, run

```sh
npm ci
npm --prefix desktop ci
npm --prefix desktop run typecheck
npm --prefix desktop run test:tools
npm --prefix desktop run test:updates
npm --prefix desktop run media
npm --prefix desktop run pack:linux
```

This produces `desktop/release/linux-unpacked/opentv` and
`desktop/release/OpenDesign-TV-0.1.0-linux-x86_64.AppImage`. Use `pack:dir` to skip
the AppImage. The first build downloads Electron and builder tools.
No signing or publishing is required.

The main process launches the packaged Electron binary in Node mode on
loopback. The ESM server, MCP entry and their shared dependencies live
in `resources/app-server` alongside the web build and skills. No system
Node is needed to run the UI. The manual MCP **stdio** command uses Node. The managed launcher
can fall back to Electron in Node mode while the installation is available.

## API environment

The **Desktop candidates** workflow defaults to `api_env=prod`. Release
builds pin Prod and omit the switching capability. Changing the environment
variable or editing a Vela profile after packaging cannot select Test.

Choose `api_env=test` for QA. Check the **TEST** badge before testing
payments. **Settings → General → API environment** lets you switch after
confirmation. **Prod can incur real charges.** Switching saves the canvas,
interrupts active tasks and restarts the app. The candidate remembers your
selection, requires a new login on every switch, and keeps its Vela session,
settings and browser storage separate from release builds. Auto-update is
disabled for these candidates to prevent replacement by a production build.

For source development, run `OPENTV_API_ENV=test npm run dev`. For a local
candidate, run `OPENTV_API_ENV=test npm --prefix desktop run pack:dir`.
Set the variable in the shell before starting either command.

| Destination | Prod | Test |
| --- | --- | --- |
| Vela API, media, billing | amr-api.open-design.ai | vela-api.powerformer.net |
| Link models and generation | amr-link.open-design.ai | vela-link.powerformer.net |
| Activation, pricing, dashboard and top-up | open-design.ai | open-design.powerformer.net |
| Go | go.open-design.ai | corouter.powerformer.net |
| Prism templates | r.open-design.ai | r.powerformer.net |
| Release-only template files | releases.open-design.ai | Blocked |
| Hosted skill catalog | releases.open-design.ai | Use bundled skills |
| OpenDesign TV Tracert | tracert-analytics.com | Disabled |

Test has no configured R2 release mirror. Templates that depend on
production-only downloads may be unavailable. OpenDesign TV does not substitute
production links when a Test service is unavailable.

## OpenDesign Cloud connector

Keep npm optional dependencies enabled. The root lock pins
`@powerformer/vela-cli` 0.1.14. Native builds for macOS arm64/x64, Windows
x64 and Linux x64 copy its platform-specific vela executable into
`resources/app-server/connector`. The prebuild check fails before Vite if a native package is missing.
To recover from `npm ci --omit=optional`, run `npm ci --include=optional`
in the repository root. Account commands use the binary directly, without a Node shim or
the unrelated OpenCode payload. OPENTV_VELA_BIN and VELA_BIN still take
precedence.

The desktop server also bundles `@powerformer/prism-client` for Pricing.
Its npm metadata declares `UNLICENSED`. The notices generator records the
reviewed version separately and rejects unknown private dependencies.
Confirm redistribution permission for both Prism and the connector before
distributing a release.

The Linux smoke test checks the real local account status and connector
version with a temporary home and empty PATH. It holds the settings login
POST at the renderer boundary, checks the busy state and responds locally.
It does not authorize an account or exercise live OAuth.

## Media tools

Build natively for each target. The media step verifies SHA-256 before
extracting FFmpeg 8.1.4, OpenH264 2.7.0 and zlib 1.4. It builds standalone
LGPL 2.1+ FFmpeg programs with GPL, nonfree, version3, network protocols
and external library autodetection disabled. OpenH264 replaces x264
for H.264 output. The MP4 pipeline also uses native AAC and mov_text.
On x86-64, install `patch` for the [FFmpeg vertical scaling fix](https://github.com/FFmpeg/FFmpeg/commit/62285be0096319310d7012bbab1739db79926c4d).
The build script verifies the patched file and ships the patch with the sources.
Set MEDIA_JOBS for compiler parallelism (default 4). Build macOS with
Xcode command-line tools and pkg-config. Both Mac builds set
`MACOSX_DEPLOYMENT_TARGET=13.0` for all media dependencies, ffmpeg and
ffprobe. [Electron dropped macOS 12 support in version 44](https://www.electronjs.org/docs/latest/breaking-changes/#removed-macos-12-support).
Electron 45 requires macOS 13 (Ventura) or later on both architectures.
Verify `LSMinimumSystemVersion` in the app's Info.plist and check both media
binaries with `xcrun vtool -show-build` before distribution.

On Windows use MSYS2 UCRT64,
GNU make, GCC, pkgconf and the archive utilities above. Build from
a directory and temporary path without spaces. Installed paths can contain spaces.

In resources/app-server/media see MEDIA.txt, SOURCES.txt, the license
texts, and sources/ with corresponding build sources and build script.
OpenDesign TV uses FFmpeg under [LGPL 2.1+](https://ffmpeg.org/legal.html).
Keep all notices and sources in distributed packages. Review H.264/AAC
patent licensing before distribution. [Cisco's binary program](https://www.openh264.org/faq.html)
does not cover our self-built OpenH264. Inventory the exact artifacts
and provide source access alongside public downloads.

Resolution order for each tool is an explicit FFMPEG_PATH or FFPROBE_PATH,
then the packaged tool, then local installations. Restart after overriding.
Tool overrides and PATH entries must be absolute. On Windows use local
drive paths. Use an override with libx264 or libopenh264 and amix normalize
support. Encoder detection is cached per executable for the server lifetime.
The OpenH264 video bitrate is limited to 0.5–50 Mbps.

## Headless verification

Use a Linux host with Electron's shared libraries (including GTK 3, NSS
and ALSA). The smoke test uses Chromium's headless Ozone backend, a
temporary home and an empty PATH. It checks the packaged renderer, folder
picker button and bridge, HTTP and stdio MCP handshakes, runtime state,
media status in Settings → Privacy, project API
and canvas, then closes the window, checks the sidecar PID and repeats
with the saved project after a full restart.

Run twice. Each run exports an MP4 through the packaged stitch endpoint
and probes H.264, AAC and timed text, with an empty PATH and no overrides.

```sh
npm --prefix desktop run smoke:linux
npm --prefix desktop run smoke:linux
```

On hosts without system FFmpeg, add `-- --missing` to test the warning and
non-media operations after removing the tools from the temporary copy.
To check overrides, supply both absolute paths

```sh
FFMPEG_PATH=/path/to/ffmpeg FFPROBE_PATH=/path/to/ffprobe npm --prefix desktop run smoke:linux -- --media
```

On an isolated test machine that disallows unprivileged user namespaces,
append `-- --no-sandbox` to the default test or `--no-sandbox` after
`--media`. This flag applies only to the test launch. Keep sandboxing on
for distribution. The test does not interact with a native file dialog.

The packaging hook on every platform checks that the sidecar uses the
bundled FFmpeg and ffprobe, then sends a black 320×180 clip through the
packaged stitch endpoint. It decodes the first 1080×1920 frame and checks
every Y, U and V sample against limited-range black (16, 128, 128) with
a tolerance of four levels for H.264 compression.

## Other platforms still to verify

- macOS — sign the app and helpers with Developer ID, check hardened
  runtime entitlements for Electron's JIT and the Node-mode helper,
  verify the RunAsNode fuse, notarize, staple and test both architectures.
- Windows — build and test NSIS installation, upgrade and uninstall,
  verify sidecar shutdown and paths with spaces. Unsigned packages can
  trigger SmartScreen and unknown-publisher warnings.

## Updates

Production builds check the stable R2 feed after the first window loads,
every four hours and 30 seconds after waking from sleep. Background failures
are silent. Development and test-environment builds never check the feed.

- Developer ID signed Macs and installed Windows NSIS builds download
  updates in the background. A silent notification appears once per
  version when ready. Later checks leave the staged version in place
  until exit. Quit normally to install the update, or click the
  notification to restart now. Both paths use the existing canvas save
  and sidecar shutdown sequence. Once a background update is verified,
  the macOS application menu also offers **Restart to Install** with the
  staged version, even if notifications are off. Closing the last Mac
  window leaves the app running, so use **Quit** to install on exit.
- OpenDesign TV checks the running Mac app with `codesign` and waits for Squirrel
  to stage the update. Unsigned and ad-hoc Mac builds skip checks.
  Keep the main executable named `OpenTV` in both the DMG and ZIP. ShipIt
  then updates an original `OpenTV.app` in place and treats a fresh
  `OpenDesign TV.app` as a renamed bundle, preserving its path as well.
  Both use the OpenDesign TV display name. Keep the signed `OpenTV Helper`
  alongside the regular `OpenDesign TV Helper` so an existing Agent can run
  `~/.opentv/run-mcp.mjs` even after an update on quit, before first launch.
- The per-user Windows installer runs silently on exit. Until publisher
  verification is configured, Windows trusts the stable HTTPS feed and
  checks the installer against its SHA-512 digest. Anyone able to replace
  both the feed and installer can distribute a matching update.
- Portable Windows and Linux AppImage builds only prompt. Opening the
  fixed R2 installer link, deferring, or skipping a version does not
  trigger automatic installation. Unpacked Linux builds skip checks.

On Windows, select **Settings → About & Updates → Check for Updates**.
You can also search Settings for “updates”. The custom Windows title bar
has no visible native Help menu. On macOS and Linux, use **Settings → About**
or select **Check for Updates…** in the macOS application menu or Linux Help
menu. About shows the running desktop version until you restart.

A manual check shares any pending background request,
reports the current version or a brief failure reason, and offers **Restart
now** when an update is ready. Prompt-only builds show available releases
even if previously skipped.

Run `npm --prefix desktop run test:updates` for offline simulations.
The candidate builds never publish. For future release testing, retain the
matching installers, block maps, signed Mac ZIPs and latest*.yml metadata.
The release script combines both Mac ZIP entries in one latest-mac.yml.
Keep `minimumSystemVersion: 22.0.0` in that feed. The updater checks the
Darwin kernel version from `os.release()`, so macOS 12 (Darwin 21) skips
the download and macOS 13 (Darwin 22) qualifies.
Validate an upgrade from an older installed version on each OS with a
controlled feed before enabling public distribution.

## Windows x64 acceptance checklist

Use the [macOS and Windows release checklist](../docs/qa/desktop-parity.md) for signed builds, cross-platform comparisons and known regressions.

After native media preparation run `npm --prefix desktop run pack:win`.
This builds assisted NSIS with a stable app ID and a distinct setup name.
The optional portable target has its own filename and only prompts for updates.

- Check an unsigned installer in a clean VM. Record any SmartScreen or
  unknown-publisher warning. Install as a standard user into a writable
  directory containing spaces and non-ASCII characters.
- Open both shortcuts without system Node or FFmpeg. Check the folder
  picker, create a project, export and reopen it. Verify the bundled
  executables and FFmpeg concatenation with spaces in the temp path.
- Close the window. Verify the sidecar exits, the port is released and
  runtime.json is removed. Repeat while upgrading from the previous
  version using the manually downloaded NSIS installer. Confirm shortcuts,
  the chosen install path and projects survive without duplicate entries.
- For a staged background update, let the banner expire. Click the retained
  notification in Notification Center and verify a single restart into the
  new version. Repeat with the live banner. Use the default project directory
  for the relaunch check. A process-local `OPENTV_PROJECTS_DIR` override is
  not a saved preference and may be absent from the installer-launched app.
- Uninstall while open and after a normal exit. Confirm shortcuts and
  program files are removed, projects survive and no sidecar remains.

## Manual candidate workflow

Desktop candidates runs only via workflow_dispatch. It creates Actions
artifacts for Apple silicon and Windows x64 NSIS by default. Enable
`include_mac_x64` for Intel Macs or `include_linux` for the Linux x64
AppImage. Both options default to false. The workflow never tags or
publishes releases.

Apple silicon builds default to Blacksmith's `blacksmith-6vcpu-macos-15`.
Select `macos-15` or `macos-26` in `mac_arm64_runner` to use GitHub-hosted
runners. Both macOS 15 hosts share the same R2 keys and artifact names.
Intel builds use GitHub's `macos-15-intel` so media tools, the Vela CLI and
packaged smoke tests all run on the target architecture.

For a single internal download, choose `profile=test` and `test_platform`
(`windows`, `mac-arm64` or `linux`). Windows skips signing and approval.
Mac requires signing and skips notarization. Intel is excluded. This choice
is independent of `api_env`. A newer dispatch replaces the previous candidate
on the same non-main branch, even when the platforms differ.

The following settings apply to the default `profile=release`. Stable releases
require `include_mac_x64`, `sign` and `notarize` enabled. Both signing options
default to true. Windows signing also requires the repository setting below.
Notarization is macOS only. Run signed builds only on trusted
revisions. For an unsigned internal build, turn off both options.
Without notarization, the macOS job summary includes first-launch instructions
for internal testers.

| `sign` | `notarize` | macOS package | Required Apple secrets |
| --- | --- | --- | --- |
| false | false | Unsigned | None |
| true | false | Developer ID signed | `APPLE_SIGNING_CERTIFICATE_BASE64`, `APPLE_SIGNING_CERTIFICATE_PASSWORD` |
| true | true | Signed and notarized | Both signing secrets plus `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` |

Requesting notarization without signing fails before any platform builds.
Both signed modes use the hardened runtime and verify the Developer ID
signature and JIT permission on the main app and Node-mode Helper.
Without notarization, Gatekeeper may reject the download. The workflow
logs the `spctl` assessment without failing the build. With notarization,
the app must pass `xcrun stapler validate` and Gatekeeper must report
`Notarized Developer ID`. Signed builds also verify the packaged binaries'
architecture and check that FFmpeg and ffprobe target macOS 13.0.
Check Gatekeeper on a fresh Mac
and test the actual downloaded DMG and extracted ZIP on both chips.

### Windows signing

Windows builds warn and produce an unsigned installer when `sign=false`
or the repository variable `WINDOWS_SIGNER` is unset or `none`. To enable
signing, configure these settings in order.

1. Create the GitHub environment `windows-signing` with required reviewers
   and allow the `main` branch only. Review the selected commit before
   approval. Release sync only copies published files and needs no tag access.
2. Add environment secrets `CERTUM_EMAIL` and `CERTUM_OTP`. The latter is a
   TOTP seed, never a one-time code. Check the authenticator URI. A bare
   Base32 secret means SHA-256, six digits and 30 seconds in ssign v0.1.12.
   For different parameters, store the complete URI with explicit
   `algorithm` (SHA1, SHA256 or SHA512), `digits` and `period` as the secret.
3. Set repository variable `WINDOWS_PUBLISHER` to a PowerShell wildcard
   pattern matching the expected certificate Subject. Include the full
   publisher name and field delimiters, for example `CN=Example Corp, *`.
4. Set repository variable `WINDOWS_SIGNER` to `ssign` last. With `sign=true`,
   missing configuration, login failures and verification errors now fail
   the Windows job. Signing runs are serialized.

Signing requires an ephemeral GitHub-hosted Windows runner. The workflow
checks the pinned ssign ZIP and requires a valid Microsoft signature on
the x64 SignTool from Windows SDK `10.0.26100.0`.

**Session storage exception.** ssign v0.1.12 derives codes locally but has
no switch to disable its disk cache or keep the session in memory only.
It writes the account email, certificate details and a signing-capable
bearer token in plaintext to `ssign/session.json`. The TOTP seed stays out
of the file. Only ssign receives the fresh session path under `RUNNER_TEMP`.
Its Windows ACL grants access only to the runner account. Other processes
running as that account could still read it, so approve only trusted code.
The directory is outside all caches and artifact uploads. An always-run step
removes it and checks that it is gone, even after a packaging failure.

Microsoft SignTool verifies the installer and every installed EXE and DLL.
Trusted third-party files retain their signatures and must match their
pre-install SHA-256 hashes. OpenDesign TV, its bundled tools and the NSIS installer
and uninstaller must share one Certum certificate matching `WINDOWS_PUBLISHER`
and a timestamp issued under `Certum Timestamping 2021 CA`.
Also check the UAC publisher on a clean Windows 11 VM.

#### Manual fallback on Windows

Install the Windows SDK and Certum SimplySign Desktop on a trusted Windows
machine. Log in interactively and select the code signing certificate from
`Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert`. After preparing media
and building the desktop app, run electron-builder from `desktop` with
`--win nsis --x64 --publish never` and a local custom signing hook. In that
hook, skip verified third-party files and run the following commands on
each remaining file, including both NSIS executables. Use the selected
certificate thumbprint and the file path supplied by electron-builder.

```powershell
signtool sign /sha1 $thumbprint /fd SHA256 /tr http://time.certum.pl /td SHA256 $file
if ($LASTEXITCODE) { throw 'Signing failed.' }
signtool verify /pa /all /tw $file
if ($LASTEXITCODE) { throw 'Verification failed.' }
```

Check the installed files and publisher, then disconnect SimplySign Desktop.
