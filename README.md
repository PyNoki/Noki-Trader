# Noki Trader

A local Windows dashboard for managing Path of Exile 2 Trade searches in Chrome, Edge or Firefox. Save a watchlist, edit prices, stagger live searches and open a match in the official Trade site.

[**Download NokiTrader.exe**](https://github.com/PyNoki/Noki-Trader/releases/latest/download/NokiTrader.exe) · [Releases and SHA-256 checksums](https://github.com/PyNoki/Noki-Trader/releases/latest)

**Updating from 0.3.0 or 0.3.1** — the old version can show “Noki Trader could not start” with “Object reference not set” while it exits. If this appears immediately after confirming an update, click **OK** so the updater can continue. If the updater already timed out, close the old app and replace `NokiTrader.exe` with the [latest download](https://github.com/PyNoki/Noki-Trader/releases/latest/download/NokiTrader.exe). Leave the browser connector installed to preserve your presets.

## Connect through PoeNoki

[PoeNoki](https://github.com/PyNoki/PoeNoki/releases/latest) 1.1.0 and newer can manage your portable copy and browser connector. Select **Noki Trader → Locate EXE** if you already have Trader, then open **Browser**. Keep using the browser profile where you sign in to Trade.

- **Chrome and Edge** need **Load unpacked** once per profile. Keep the connector folder in place. When you update Trader through PoeNoki it prepares the new files in that folder. Launch Trader and open the dashboard. It asks an older connector to reload automatically when searches are idle. Reload existing Trade pages after the upgrade.
- **Firefox** needs a [signed add-on](docs/Firefox.md) for a permanent install. Use **Browser → Firefox** in PoeNoki when a matching signed release is available. Confirm the installation in Firefox and leave add-on updates enabled. The temporary option still disappears on restart.
- **Check connection** reports the version last seen by an open dashboard in each browser. A closed or sleeping dashboard may appear offline. Reopen it before attempting setup again. Reports expire after 45 seconds. They contain only the browser family, version, installation type and busy state.

## First launch

1. Save `NokiTrader.exe` in a writable folder on your Windows PC. Keep its filename for in-place updates. The executable is unsigned. Download it from this repository and compare its SHA-256 hash with the release checksum.
2. Run the EXE. A small status window appears on the taskbar and adds a tray icon. When the app is ready, it opens [the local dashboard](http://127.0.0.1:47853/) in your default browser. If you normally trade in another profile, open that address there. You can paste links, save presets and edit prices immediately.
3. Choose the browser you use for Trade in **Connect PoE 2 Trade**. You can reopen this guide later with **Browser setup**. The browser buttons copy the setup address. If the browser is installed in a custom location, open it manually.
   - **Chrome** or **Edge** — paste the copied address into a new tab and press Enter. Turn on **Developer mode** and click **Load unpacked**. Select the folder shown by the dashboard, `%LOCALAPPDATA%\NokiTrader\Connector`.
   - **Firefox** — follow the [permanent installation guide](docs/Firefox.md) for a signed build. For a temporary session, open **This Firefox** via `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and select `%LOCALAPPDATA%\NokiTrader\Firefox\manifest.json`. Firefox [removes temporary add-ons on restart](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/). Export your presets before closing Firefox or switching installations.
   - **Copy path** copies the folder for Chrome and Edge or the full file path for Firefox. **Open folder** opens the corresponding directory in Explorer.
4. Click **Refresh** on the dashboard and reload any open Trade pages in that browser. Use **Open Trade** to check your session. If prompted, sign in on the [official site](https://pathofexile2.com/trade/search/poe2) and press **Resume** back in the dashboard. The app never requests your password, session cookie or API key.

The browser connector is required because a localhost page cannot access another site's signed-in tab or operate its buttons directly. Your existing browser profile handles login. Use the same profile for Trade and the dashboard.

**Moving from Trade Dashboard 0.2** — stop searches and choose the version number, then **Export JSON** in the old extension. Disable the old extension to avoid duplicate controls. After connecting Noki Trader, select the version number and **Restore backup**. Backups include names, full search links, price history links and filtering preferences. Keep them private.

## Bring over your searches

- **Import tabs** saves open PoE 2 item searches without closing them. Close your old live copies after verifying the import. Outside live URLs count toward the cap.
- On a results page press **Send to trade dashboard** in the lower left. Run the search first so the URL contains your latest criteria.
- Use **Add preset** to paste a link, or the pencil button to change a name, price range or currency. Empty price fields remove those limits. Other query filters are preserved. Active searches restart through the queue after a change.
- The editor offers the current, previous and original links when distinct. A short server ID can be saved, but price editing requires a full URL with the search filters.

## Run the watchlist

Switch on one search or press **Start all**. Each search opens its saved filters directly in a background tab in the same browser window. Chrome and Firefox group these tabs when available. If grouping fails, the search stays open. Select the eye icon or a recent match to see the managed results. The external arrow opens a separate copy of the saved search.

After updating from 0.4.4 or earlier, refresh the connector and check for **Individual Trade tabs** in the watchlist header. Existing idle watchlists switch once to this mode. Your saved queries, price history, limits and Grabber preferences stay in place. **Browser setup** shows the loaded connector version. If versions differ, use **Stop all** and **Refresh connector** in the updated dashboard. Reload any Trade pages you keep open. If the warning persists, reload the extension from your browser's extension manager and refresh the dashboard.

**Dock** keeps controls visible beside Trade. In Firefox, click Noki Trader in the browser toolbar to open the sidebar if prompted. Each live search needs its own page and connection. A queued preset has no live coverage until it starts.

For an experimental shared tab, stop all searches, open **Adjust limits** and select **Use one Trade tab**. This loads searches in frames, which can interfere with the site's navigation or a userscript. If you see a blank form or Grabber is missing, return to individual tabs. **Retry in individual tabs** switches modes and retries one failed preset. Closing the shared tab interrupts every search inside it.

Starts are at least five seconds apart. Each managed page has up to 20 seconds to display one recognizable, enabled English **Activate Live Search** button. It receives at most one activation click. Green means authentication or an incoming listing confirmed the live feed. If a control is ambiguous or a page stays at **Check Trade**, inspect the page manually. The connector never clicks Travel, Whisper, trade confirmations or sign-in prompts. A separate optional userscript can handle travel if you opt in.

Trader checks the filters when Trade rewrites a results link. A currency with blank price limits still requires that currency. A stat with blank limits still has to be present. Trade can reorder the rows of an **And** group, omit default checkboxes or fill in blank limits without disconnecting the search.

During startup Trader waits for the results page to finish loading before reporting a mismatch. If **Check search** appears, compare the league, stats, currency and price limits. Trader leaves a different search alone. Saving a valid link again clears the last warning on an inactive preset. Stop any manually started live search for that preset before switching it on in Trader.

**Cancel queue** leaves running searches alone. **Stop all** removes pending starts and requests **Stop Live Search** on each managed page if available, then closes those managed pages. A page repurposed for another search or site is left open. Closing the dashboard or exiting the tray alone does not stop browser searches. Stop them first. If the browser restores old tabs after a reboot, check them before starting again.

## Optional travel controls

The connector works without a travel script. **Passed** counts listings that made it through the filter. It does not count trips or confirm that a seller is available.

Install Poe Trade Grabber separately in the same browser profile. To link your searches, follow these steps.

1. Start a search and select **Link on Trade** in the Travel panel. If the panel says **Check Grabber on Trade**, check that Tampermonkey and Poe Trade Grabber are enabled on the Trade site.
2. In Grabber 5.4.5 or later, click **Noki Off** on the compact bar to switch it on. On the expanded bar, use **Allow Noki Trader to arm**. In 5.4.4, open Settings, check that option and save. The permission applies to Trade tabs on the same site in this profile. Choose your travel mode and interval in Grabber.
3. In the dashboard, switch **Arm Grabber** on and confirm. Leave **Arm on future starts in this browser** checked to arm new searches when they go live, or clear it for this session only. Opening the dashboard alone does not start searches.
4. Check the Travel panel. **Needs link** means a live tab still needs Grabber or its permission. **Armed** means every live search has acknowledged Arm. **Partial** means some have. The **Not armed** filter lists live pages missing acknowledgement. A sleeping or disconnected page may lose its acknowledgement.

Switch **Arm Grabber** off to disarm all managed searches and clear the remembered choice. Live Search stays connected. Turning **Noki** off on Trade revokes the site's permission while keeping the dashboard preference. **Stop all** closes the managed pages and keeps your preference for next time. Switch **Auto-arm** off to clear it while idle. Restoring a backup cannot enable it.

Grabber records existing results before activation, including items inside a hidden panel. It waits for a live feed and an enabled travel button on the newest result. A previously displayed item, a skipped batch or an older item below a loading listing is ineligible. If Grabber loads late, results already present when it first sees the page are treated as existing items.

Grabber coordinates travel across same-origin tabs and frames within one browser profile. During the shared cooldown, results are skipped and additional starts wait. Existing searches stay connected. The interval is set in Grabber. Different browsers, profiles, containers and site origins have separate storage and locks. No global lock covers them. Keep your searches together in one profile. When the browser cannot coordinate the lock, travel requires the official page. Automatic travel can risk account restrictions under [GGG’s terms](https://www.pathofexile.com/legal/terms-of-use-and-privacy-policy) and [macro rules](https://www.pathofexile.com/developer/docs/index). Use manual travel where required.

## Filtering and traffic

- The default active cap is 20, adjustable from 1 to 100. Excess presets wait. This is a local setting. Trade determines how many concurrent connections it accepts. At five seconds apart, 100 starts take at least 8 minutes 15 seconds.
- The smart filter drops bursts within three seconds per search and 1.5 seconds across managed searches on the same origin. Complete repeat batches are suppressed within each search for 60 seconds. A mixed batch passes as a whole. Simultaneous arrivals can race the shared timer.
- If an existing compatible filter has set a manual or travel pause, the dashboard respects that timing. **Pause results** drops incoming batches for 30 seconds without disconnecting. Skipped batches are never replayed.
- Sign-out blocks starts. If Trade exposes rate headers showing 80% usage, the dashboard waits for that rule's time window. HTTP 429 or live close code 1013 blocks starts and managed results until the countdown finishes and you press **Resume**. The dashboard respects an exposed Retry-After, with a 60-second fallback. The site controls network connections and retries. Throttling is still possible.

## Updates and data

Click the tray icon to show Noki Trader. Double-click to open the dashboard. Closing or minimizing the status window leaves the app running. Use **Exit** on the tray menu to quit. If the icon is under the **^** arrow by the clock, use **Tray settings** in the status window to choose which icons Windows shows.

Noki Trader checks GitHub at startup by default. Change **Check for updates on startup** in the status window or use the version number on the dashboard for the same setting and JSON backups. An unavailable update service will not prevent your dashboard from opening. When an update is available, choose **Install & restart** or **Open dashboard** to continue with the installed version.

The status window shows download progress, verification and installation. The updater verifies the release URL, SHA-256 digest, product and version, then keeps the previous executable as `NokiTrader.previous.exe`. Once the updated app is serving the dashboard it opens your default browser automatically. If startup fails, the updater can restore the previous executable.

If an older update stopped with a socket error, exit any remaining Noki Trader copies and replace `NokiTrader.exe` with the [latest download](https://github.com/PyNoki/Noki-Trader/releases/latest/download/NokiTrader.exe). Keep the same browser profile and connector. If another application is using port 47853, close that application before reopening Noki Trader.

Stop searches before updating. If Chrome or Edge still shows the old version after opening the dashboard, choose **Refresh connector** or the extension reload button and refresh Trade pages. Keep the connector installed at the same path. Firefox handles signed updates through its Add-ons Manager. Presets are saved locally per browser profile. Restore merges missing searches without starting them and applies filter preferences only to an empty watchlist.

The EXE binds only to `127.0.0.1:47853`. It serves the dashboard and updater status. Searches saved before the connector is available use browser-local storage and are merged on connection. The connector keeps presets and settings in extension-local storage. It uses session storage for managed tabs, queue and counters. The GitHub version check sends no watchlist data. No telemetry service is included.

## Development and limits

Requires 64-bit Windows with .NET Framework 4.8 and a desktop browser profile that allows unpacked extensions in Chrome or Edge, or temporary add-ons in Firefox 139 or later. See [Building and releasing](RELEASING.md) for the developer workflow.

This product isn't affiliated with or endorsed by Grinding Gear Games in any way. Live Trade controls are outside the documented developer API. Review the [site terms](https://www.pathofexile.com/legal/terms-of-use-and-privacy-policy) and [developer policies](https://www.pathofexile.com/developer/docs/index) before use. Site changes or browser suspension may affect detection and live searches.
