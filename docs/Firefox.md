# Firefox connector

## Install once

The permanent connector requires desktop Firefox 140 or later on Windows, Noki Trader 0.5.0 or newer and a Mozilla-signed release. Before switching from a temporary add-on, choose **Stop all**, export a JSON backup and restart Firefox.

1. Open **PoeNoki → Noki Trader → Browser → Firefox** and enable the local connection. Standalone users can run `NokiTrader.exe --enable-firefox` after placing Trader in its permanent folder.
2. Use the signed install option when available. If Firefox downloads `NokiTrader-Firefox.xpi` as a file, open **about:addons → gear → Install Add-on From File**, select that file and confirm. If no signed file is listed yet, the temporary setup remains available for that session.
3. Open Noki Trader in the same browser profile and allow the connector to run on the local dashboard and official Trade pages. Reload these pages. Check **Browser setup** for the loaded version. Restore your backup if necessary.

Leave Firefox add-on updates enabled. To check immediately, use **about:addons → gear → Check for Updates**. Firefox can install future signed versions without adding the extension again. PoeNoki also checks for a signed package. A Windows release can arrive before Mozilla finishes signing. A browser prompt can be necessary if permissions change.

If you move the EXE, enable the local connection again. To disconnect, remove the extension in Firefox and run `NokiTrader.exe --disable-firefox` or use PoeNoki. The Windows registration is specific to your account.

## Access and data

The extension uses the official Trade sites and the local dashboard to manage your selected searches. Firefox asks about browsing activity, website content, website activity and search terms. Importing open searches and managing live tabs involves Trade URLs, query details, site interactions and results. Opening those URLs and starting searches sends the chosen filters to the Trade site in your signed-in browser. Presets use local browser storage. The signed build excludes private browsing.

The native messaging host, `com.pynoki.noki_trader`, verifies a per-session value against the running Windows app and returns a yes or no answer. The local dashboard reports connector version, browser family, connection type and busy state for PoeNoki. The feed and desktop release checks use GitHub. No saved queries, trade results or login data go to GitHub.

## Maintainers

Review [Mozilla's signing requirements](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/), [distribution agreement](https://extensionworkshop.com/documentation/publish/firefox-add-on-distribution-agreement/) and [data disclosures](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/) before enabling submissions. Use an account authorized to distribute the add-on.

1. Sign in at the [Add-ons Developer Hub](https://addons.mozilla.org/developers/), complete the developer agreement and [create API credentials](https://addons.mozilla.org/developers/addon/api/key/).
2. In **PyNoki/Noki-Trader → Settings → Secrets and variables → Actions**, add repository secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`. Keep credentials out of source files and release assets. Set the repository variable `FIREFOX_SIGNING_ENABLED` to `true` only after approving automatic unlisted submission.
3. Run **Actions → Firefox connector → Run workflow** on main with **sign** for the current latest release. Main must point to its matching stable tag. Future successful **Release Noki Trader** workflows trigger this automatically. With signing disabled the workflow builds and lints only. **validate** always skips submission.
4. Check for a successful permanent installation test, the signed XPI on the versioned desktop release and a matching hash in the [Firefox update feed](https://raw.githubusercontent.com/PyNoki/Noki-Trader/firefox-updates/updates.json). Preserve this URL and the ID `noki-trader@pynoki.github.io` across versions. The dedicated branch is created on first publication.

For manual signing, use PowerShell 7.3 or later from the exact release checkout on Windows.

```powershell
.\desktop\Build.ps1
.\tools\New-FirefoxPackage.ps1
```

The generated submission ZIP in `dist` contains the readable connector files and the Firefox manifest. The ZIP is for Mozilla review only. Choose self-distribution in the Developer Hub.

For a delayed approval or an interrupted workflow, check the existing Mozilla submission before trying again. Use **retrieve** after approval if the XPI is missing from GitHub. It fetches the already signed unlisted version from Mozilla with the configured credentials and verifies its hash. If the matching desktop release already has `NokiTrader-Firefox.xpi`, use **recover** to read it from GitHub without Mozilla credentials. Both modes check the payload, install it in a clean Firefox profile and publish the [update manifest](https://extensionworkshop.com/documentation/manage/updating-your-extension/) without submitting another version. Both require the original build inputs and the signing variable above. Clear the variable after recovery if you plan to keep signing manually.
