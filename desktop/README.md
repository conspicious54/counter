# CalCounter for Mac

An Electron shell for https://dumbcount.netlify.app/, built the same way as the iPhone app in `../native-ios`: the website is the app, and the shell puts it in a menu bar dropdown. No API keys are bundled. OpenAI, USDA and Dialed stay behind the site's server routes.

## What the shell adds

- A menu bar icon. Click it to drop CalCounter down, click it again or click into another app to hide it. There is no Dock icon. The page stays loaded while hidden, so half-entered food is still there.
- Clicking away does not hide it during a recording, a barcode scan or a macOS permission prompt. Hiding it with the icon finishes the recording and turns the camera off.
- Right-click the icon for Add Food, Log Caffeine, Keep Open When I Click Away, Start at Login (off by default) and Quit. Preferences are in `menubar.json` in the app's data folder.
- Shortcuts while it is open: **⌘N** Add food, **⌘K** Log caffeine, **⌘,** Settings, **⌘1** Today, **⌘2** History, **⌘←/⌘→** previous/next day, **⇧⌘E** Export backup, **⌘W** hide, **⌘Q** quit. These call `window.counterCommand` in `app/page.tsx`.
- Camera (barcode and label scans) and microphone (voice logging) for the CalCounter origin only. macOS asks for permission the first time each is used.
- Bluetooth food scale: Chromium's Web Bluetooth path from `lib/scale/connection.ts`. The shell connects to the **Etekcity Nutrition Scale** automatically when it shows up, with no chooser. Scale hardware still needs to be confirmed on this Mac.
- Links to other sites (USDA records and so on) open in your default browser. Navigation never leaves the CalCounter origin.
- An offline retry page appears only if the site has never loaded. After the first online launch, the site's service worker reopens it offline.

The wide two-column layout, side-panel sheets, the **N** shortcut and Return-to-submit live in the web app (`app/page.tsx`, `app/globals.css`, `components/food-sheet.tsx`). A browser window 1100 px or wider gets them. The dropdown is 430 px wide, so it uses the phone layout.

## Logging food through Claude Code

Tell Claude Code what you ate ("two eggs and a slice of sourdough"). The `calcounter` skill
(`claude-skill/calcounter/SKILL.md`, installed to `~/.claude/skills/calcounter` with
`npm run install-skill`) checks your saved foods first, otherwise looks the nutrition up with
Claude's own web search, and logs the whole meal in one step through the app's command line:

    /Applications/CalCounter.app/Contents/Resources/calcounter help

The command talks to the running app over a private connection: 127.0.0.1 only, with a random
token in `~/Library/Application Support/CalCounter/bridge.json` (readable only by you). It opens
the app in the background if needed. Foods Claude finds are saved with their source pages and
show as "Web" in the app. This needs the deployed site to include `lib/agent-bridge.ts`.

## Unlocking without the access code

The site asks for an access code only before it uses the paid lookups (USDA, OpenAI). To skip
typing it, run once from this folder:

    npm run unlock

It reads `COUNTER_ACCESS_CODE` from the project's `.env.local`, checks it against the site,
gives the app a 180-day session and reopens the app.

## Data

Every device unlocked with your access code shares one copy of your log, saved foods, saved
meals, water, caffeine and targets (`app/api/sync`, stored in Netlify Blobs on the site). Each device keeps
working offline and catches up when it's back online. Before a device first syncs, it keeps a
copy of its own data in its storage (`still.pre-sync-backup.v1`). The phone sends daily totals to
Dialed, including food logged on the Mac; the Mac app doesn't send to Dialed itself.

## Build and install

```sh
cd desktop
npm install
npm run pack          # dist/mac-arm64/CalCounter.app
npm run install-app   # copy to /Applications and ad-hoc sign
```

`install-app` copies the app out of iCloud-synced Documents because codesign rejects iCloud's extended attributes. The ad-hoc signature is enough for your own Mac. Sending the app to other Macs needs a Developer ID signature and notarization.

Development against a local server: run `npm run dev` in the project root, then `npm run dev` here (it uses `COUNTER_URL=http://localhost:3000`). `COUNTER_URL` accepts HTTPS, or HTTP on localhost only.

Regenerate the icon from `public/calcounter-icon-1024.png` with `npm run icon`, and the menu bar icon with `npm run tray-icon`.
