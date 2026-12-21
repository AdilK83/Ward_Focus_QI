# Ward Focus-Cycle QI Tracker

Fast, mobile-first offline-ready PWA for hospital residents (JRs/SRs) and bedside nursing officers to log anonymous bedside and procedure spot-check audits in under 45 seconds.

## Files

- `index.html` — Mobile-first application shell with Night Mode, Paper Backup transcription toggle, and PHI guardrail
- `styles.css` — High-contrast clinical stylesheet (`#FFFFFF` / low-glare dark mode, `#0F766E` accent)
- `app.js` — Form state, PIN gate, 12-second fetch timeout, conditional barrier validation, UUID generation, offline queue with dead-letter quarantine, PHI regex check, and Standard Card modal
- `modules.json` — Single-file configuration for active module, phase, wards, shifts, roles, barriers (`B1–B4`), and all 6 clinical modules
- `manifest.json` & `sw.js` — PWA manifest and offline-first Service Worker (network-first for `modules.json`, cache fallback in Wi-Fi dead zones)
- `print-card.html` — Dynamic 2-page A4 Bedside Standard Card + 25-row Paper Backup Tally Sheet generator driven directly from `modules.json` (`?module=ETT_01`)
- `Code.gs` — Private write-only Google Apps Script backend for Google Sheets (`Raw_Log`, columns `A:P`; excluded from git via `.gitignore`)

## Monthly Module Switching (Under 2 Minutes)

Edit the top of `modules.json`:

```json
{
  "activeModuleId": "ETT_01",
  "activePhase": "Baseline",
  "phaseSchedule": {
    "enabled": true,
    "cycleStartDate": "",
    "daysPerPhase": 7,
    "phases": ["Baseline", "Intervention", "Re-Audit", "Sustainment"]
  },
  "endpointUrl": "<YOUR_DEPLOYED_APPS_SCRIPT_WEB_APP_URL>",
  "wards": ["D2 Ward", "C2 Ward", "C2-ICU", "AB5 Ward"]
}
```

### Launching & Auto-Advancing Phases (Two Supported Options)
1. **Master Google Sheet (`Cycle_Control` tab — zero code edits):** Open your Master Sheet and click **QI Cycle → Start Launch Today** in the top menu (or type a `YYYY-MM-DD` date into `Cycle_Control!B3`). Every ward phone fetches those non-PHI settings automatically in the background (cached locally for offline shifts) and advances every 7 days (`Baseline` → `Intervention` → `Re-Audit` → `Sustainment`).
2. **`modules.json` fallback (offline/git control):** Leave `Cycle_Start_Date` blank in the Sheet and set `"cycleStartDate": "YYYY-MM-DD"` in `modules.json` (or set `"enabled": false` to pin `activePhase` manually).

Paper Backup entries always resolve their phase from the selected `Observed_At` date.

## Static Hosting & Security

All asset paths are relative (`./styles.css`, `./app.js`, `./modules.json`, `./sw.js`, `./manifest.json`). Deploy the static frontend directly to Cloudflare Pages/Workers, GitHub Pages, Netlify, or any hospital intranet subfolder with no build step required. `.gitignore` keeps `Code.gs`, executive PDFs, and `Ward_QR_PNG/` out of version control.
