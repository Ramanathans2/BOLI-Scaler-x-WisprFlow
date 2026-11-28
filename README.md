# BOLI — voice-first bookkeeping for kirana shops

**Speak naturally. BOLI understands. Your business gets it done.**

**Team H3AR** · Ramanathan S · Rithika Ramesh
Wispr × Scaler **Build for Bharat**, Round 2 · Theme: **Livelihoods and Small Business**

![BOLI live spreadsheet while speaking](docs/screenshots/03_live_spreadsheet_mobile.png)

---

## 1. Overview

BOLI is a voice-first business assistant for Indian kirana stores and small retailers. The shopkeeper says what happened in the shop. BOLI builds a live spreadsheet while they speak and lets them correct it by voice. Records are saved only after the shopkeeper says "confirm". BOLI then produces an Excel workbook from the saved records and answers out loud.

Voice is the main way to use it. The screen shows what BOLI heard, what it understood, and what still needs attention.

## 2. Problem

A kirana shop handles many small transactions a day: stock bought from suppliers, sales, small expenses and customer credit (udhaar). Keeping track of them is a second job:

- Writing or typing each entry while serving customers.
- Paper notebooks that are hard to total, search or correct.
- Stock levels that live in memory until something runs out.
- Customer credit spread across pages and conversations.
- Reports and supplier sheets that take time to put together.
- Software that expects someone to click through several screens and fill in forms.

## 3. Solution

The shopkeeper speaks in their own words, for example: *"I bought 10 kilos of rice from Kumar for 500 rupees, 5 kilos of sugar for 250 rupees, and 2 litres of oil for 360 rupees."*

BOLI then:
1. Splits the sentence into separate transactions and pulls out product, quantity, unit, rate, total, supplier or customer, payment status and date.
2. Shows them as rows of a **live spreadsheet that fills in while the shopkeeper is still talking**.
3. Flags anything missing, unclear or assumed, and **asks instead of guessing**.
4. Accepts spoken corrections: *"Actually, the supplier for sugar was Ravi."*
5. Saves **only after "confirm"**, then updates stock and khata and builds the **Excel workbook from the saved records**.
6. Replies out loud, with the same reply on screen.

## 4. Target users

Owners and staff of small independent grocery (kirana) stores in India, and similar neighbourhood shops that buy from a few suppliers, sell many small quantities and give credit to regular customers.

## 5. Core capabilities

| Capability | Status |
|---|---|
| Voice entry of purchases, sales, expenses and payments | Implemented |
| Several transactions in one sentence (also without punctuation) | Implemented |
| Live spreadsheet that fills in while speaking, with tentative, new, changed, missing and uncertain values marked | Implemented |
| Corrections by voice ("make it 6 kilos", "the supplier was Ravi", "remove the last entry") | Implemented |
| Confirmation before saving; duplicate-save protection | Implemented |
| Stock recalculated from every purchase, sale and adjustment | Implemented |
| Customer khata (udhaar) and supplier dues | Implemented |
| Business questions ("How much did I sell today?", "Who owes me money?") | Implemented |
| Excel reports by voice, changed by follow-up commands ("only unpaid", "sort by highest amount") | Implemented |
| Spoken replies | Implemented (depends on the browser's installed voices) |
| Voice navigation ("open the stock screen") | Implemented |
| Hindi and Tamil | Partial: speech recognition in en-IN, hi-IN and ta-IN; mixed Hinglish and Tamil-English words understood, not full grammar |
| Offline voice, multi-device sync, billing and payment integrations | Planned |

## 6. The voice-first experience

Tap **Speak**, then:

1. *"I bought 10 kilos of rice from Kumar for 500 rupees."* A row appears while you speak.
2. *"Also bought 5 kilos of sugar for 250 rupees."* A second row appears. The supplier is **not** guessed from the previous sentence.
3. *"Actually, the supplier for sugar was Ravi."* Only the sugar row changes.
4. *"Add 2 litres of oil for 360 rupees."*
5. *"Check the sheet for mistakes and tell me the total."* BOLI replies: *"… Oil: Supplier not said. 3 items, total ₹1,110."*
6. *"Finish the sheet and generate the Excel file."* BOLI reads back what is unknown (supplier for oil, payment status) and asks you to confirm.
7. *"Confirm."* The 3 purchases are saved, the `.xlsx` downloads, and BOLI says *"Your Excel report is ready."*

Payment status that was never said is shown and saved as **"Not specified"**, never assumed to be "Paid". BOLI's spoken replies wait until the microphone stops, so it does not hear itself.

| Live sheet | Correction | Confirmation | Excel |
|---|---|---|---|
| ![](docs/screenshots/03_live_spreadsheet_mobile.png) | ![](docs/screenshots/04_conversational_correction_mobile.png) | ![](docs/screenshots/05_confirmation_mobile.png) | ![](docs/screenshots/06_excel_generated_mobile.png) |

## 7. Architecture

```
Microphone
  └▶ speech.ts      browser Web Speech API session: start/pause/resume/finish, interim vs confirmed words,
                     duplicate-fragment merging, keeps text if the browser stops listening
  └▶ assistant.ts   command engine: split utterance → score intent with context → handler
                     (record, live sheet, correct, confirm, cancel, query, report, Excel, modify, search, navigate, help)
  └▶ parser.ts      words → structured transaction drafts; flags missing / ambiguous / assumed values
  └▶ store.tsx      single source of truth (localStorage), validation, atomic batch save,
                     stock and cost of goods recalculated from history
  └▶ reports.ts     report spec → rows from saved records → real .xlsx (SheetJS)
UI: Voice.tsx (conversation) · LiveSheet.tsx (live spreadsheet) · screens.tsx (Home, Stock, Records, Reports, Khata, Settings) · Showcase.tsx (Discover BOLI)
```

## 8. Technology stack

React 19, TypeScript, Vite 6 · Web Speech API (speech recognition and synthesis, built into the browser) · SheetJS `xlsx` (Excel files) · Recharts (charts) · lucide-react (icons) · Node's built-in test runner · Docker and nginx for serving.

**No AI or LLM provider and no API keys are used.** Commands are understood on the device by BOLI's own rules.

## 9. Installation (without Docker)

Requires Node.js 20 or newer.

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # automated tests
npm run build      # production build in dist/
```

## 10. Docker Compose

```bash
docker compose up --build
```

Open **http://localhost:3000**. No `.env` file is needed.

## 11. Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `BOLI_PORT` | No | `3000` | Host port used by `docker compose` |

No secrets or API keys exist. To change the port, copy `.env.example` to `.env`.

## 12. How to run and use it

- Use **Google Chrome or Microsoft Edge** for voice input. Allow the microphone when asked.
- Open the app as **http://localhost:3000** (or over HTTPS). Browsers block the microphone on plain-http network addresses.
- Voice recognition needs an **internet connection**: Chrome uses Google's speech service, Edge uses Microsoft's.
- In other browsers, or without a microphone, everything works by typing in the same box.
- **Profile & settings → Voice services** shows what your browser supports.
- **Profile & settings → Discover BOLI** opens the product showcase.

## 13. Screenshots

| Main screen | Voice | Product showcase |
|---|---|---|
| ![](docs/screenshots/01_main_screen_mobile.png) | ![](docs/screenshots/02_voice_interaction_mobile.png) | ![](docs/screenshots/07_product_showcase_mobile.png) |

Desktop screenshots: [live sheet](docs/screenshots/03_live_spreadsheet_desktop.png) · [Excel report](docs/screenshots/06_excel_generated_desktop.png).

## 14. Known limitations

- Voice input needs Chrome or Edge, an internet connection, and localhost or HTTPS. Recognition quality depends on the browser's speech service.
- Hindi and Tamil: speech recognition works, but only mixed everyday words and numbers are understood, not full grammar.
- Data stays in one browser on one device (export a backup from Settings). There is no cloud sync.
- Spoken replies depend on the voices installed on the device.
- Words still being heard can briefly show partial numbers in the faded, tentative row. Tentative rows are never saved.
- The JavaScript bundle is about 1 MB.

## 15. Roadmap

1. Voice bookkeeping and transaction understanding — **current**
2. Inventory and customer / supplier khata — **current**
3. Voice-generated Excel reports and business insights — reports **current**, insights **in progress**
4. Reliable multilingual conversations (natural Hindi, Tamil and more) — **in progress**
5. Multi-device access, cloud sync and integrations with billing, inventory and payment systems — **future**

## 16. Team

**Team H3AR**
- **Ramanathan S**
- **Rithika Ramesh**

Built for the Wispr × Scaler *Build for Bharat* hackathon, Round 2.
