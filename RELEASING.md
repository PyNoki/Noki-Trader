# Build and release Noki Trader

Use Windows with the .NET Framework 4.8 compiler, Windows PowerShell 5.1 or PowerShell 7, and Node.js 24 for the tests. The app uses Windows Forms and the operating system's .NET Framework. No package installation or separate server is required by end users.

## Local verification

Run these commands from the checkout root.

```powershell
node --test "tests/*.test.cjs"
.\desktop\Build.ps1 -Test
Get-FileHash -Algorithm SHA256 -LiteralPath ".\dist\NokiTrader.exe"
```

The isolated HTTP and update tests use 127.0.0.1 port 47863. The production EXE lifecycle check briefly binds port 47853. Exit any running Noki Trader tray process before testing. The build embeds an allowlisted ZIP and application icon in `dist\NokiTrader.exe`. Runtime files and both browser connectors are extracted on launch into the user's local app-data directory. Do not commit extracted files, the per-run connector proof, user backups, or compiled executables.

The build also compiles a temporary `UPDATE_TESTS` variant for `desktop/Test-Update.ps1`. It simulates an older version passing the dashboard listener to the updater after serving HTTP requests. The test checks the executable swap, startup acknowledgement, browser launch request, backup and helper cleanup in a temporary directory. Browser launch is simulated. The test variant is never distributed.

The build runs `desktop/Test-Lifecycle.ps1` on the actual EXE. This starts the Windows message loop with an invisible tray icon, checks for the isolated connector folder and startup preference, requests shutdown, and requires exit code 0. To repeat the check on a verified download, run `./desktop/Test-Lifecycle.ps1 -Executable ./dist/NokiTrader.exe` with the appropriate file path.

Check the browser with a separate test profile. The executable supports `--test-host` for an isolated temporary connector folder, without launching a browser, showing tray controls or contacting the updater. Only the test host accepts the local shutdown test command. On that host, browser and folder launch requests are dry runs. Check the `Connector` folder in Chrome or Edge and the `Firefox/manifest.json` file in Firefox. The application's real login and live search behavior must be verified separately from fixtures.

## Publish

The Windows runner checks the launcher's connector preparation and opt-in Firefox registration with `desktop/Test-ConnectorInstall.ps1`. The test checks native message framing and acceptance only while the host is running. After a successful desktop release, the **Firefox connector** workflow runs separately. Check the [signing setup and recovery instructions](docs/Firefox.md) and verify the signed XPI and update feed before announcing Firefox support for that version.

1. Increase the three-part `version` in `manifest.json` and commit the project changes to `main`. This version also sets the Windows file version.
2. On GitHub choose **Actions → Release Noki Trader → Run workflow** on main. Alternatively push an exact matching tag such as `v0.4.3`. Use one trigger per release.
3. Verify the Windows job builds successfully, tests pass and the release contains `NokiTrader.exe` and `SHA256SUMS.txt`. Compare the uploaded executable's size and SHA-256 digest to the checksum and GitHub asset metadata.
4. Share the [stable download link](https://github.com/PyNoki/Noki-Trader/releases/latest/download/NokiTrader.exe). The app uses the public repository in `channel.json`. It ignores drafts and prereleases. The channel contains no credentials.

The updater checks the immutable versioned asset URL and GitHub digest, confirms a matching product and version, stages a verified file on the same volume, and requests a restart. The old executable is retained as `NokiTrader.previous.exe`. A successful startup signals the waiting helper to finish. A failed launch can roll back automatically if the new process has exited. If manual recovery is needed, quit the running app and restore the previous copy to the original filename.

The optional `tools/package.cjs` script builds a development ZIP for inspecting browser assets. Public users should get the Windows EXE from GitHub Releases.
