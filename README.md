# Hypershot Weapon Analyzer

Web analyzer and comparator for Roblox Hypershot weapons. Scoring, 200 HP TTK simulation, spread analysis, threshold calibration, and Discord text parsing run in a Rust engine compiled to WebAssembly, paired with a Next.js App Router frontend, Firebase Firestore real-time sync, and an encrypted server-verified admin layer.

Live production URL: https://hypershot-weapon-analyzer.vercel.app

## Features

- **Rust WebAssembly Scoring Engine (`rust-engine/`)**
  - Separate calibration tables and stat weights per Loadout (`Primary`, `Secondary`) and Sub-Loadout (`Rifle`, `SMG`, `Shotgun`, `Sniper`, `Pistol`, `Automatic`, `Misc`).
  - **12 Misc Sub-Categories (Archetypes)** with dedicated firing mechanics and thresholds:
    - Primary Misc: `Bow` (arrow draw delay), `Explosive` (shell-by-shell reload), `Semi Laser` (long-range tap), `Auto Laser` (long-range spam), `Shotgun` (ascending pellet spread + stud falloff), `Minigun` (3s spin-up delay with Active TTK vs Cold Start TTK).
    - Secondary Misc: `Drill` (contact-range penalty), `Raygun` (hit + equal-damage splash), `One-Tap`, `One-Tap Spread`, `Thrower` (mini shotgun + stud falloff), `Bomb` (small-mag explosive).
  - **11-Tier Scale + Perfection Tier (1-100%)**: `F`, `E`, `D`, `C`, `B`, `A`, `S`, `SS`, `SS+`, `WTF`, `WTF+`.
  - **200 HP Duel TTK Simulation** factored into weapon scores with `Auto`, `Semi`, and `Burst` cadence modeling.
  - **10-Bar Spread Graph** (`0-8` scale) with automatic `spreadAvg`, `spreadMax`, `capBar`, and 65/35 effective spread scoring.
  - **Stud & Damage Falloff Smart Config** for Shotguns and shotgun-type Misc weapons with 0-150 stud range curves and head-to-head crossover detection.
  - **Traits Recalculation**: `Fly Swatter I-III` (+10/15/20% mid-air damage) and `Vampire I-III` (10/20/30% HP/hit and HP/s lifesteal).
- **In-Game Weapon Rarity System**
  - 7 Hypershot rarities (`Secret`, `Mythic`, `Legendary`, `Epic`, `Rare`, `Uncommon`, `Common`) reflected across weapon thumbnail frames, weapon title colors, inline badges, and toolbar filters.
- **Nerf / Buff Patch History**
  - Cloned patch modal for recording post-patch stats and spread (including OCR screenshot autofill).
  - Latest Buff/Nerf stats automatically become the active default stats while older snapshots are archived to the Inspect Balance Patch History timeline.
  - Green upward arrow (`Buff`) and red downward arrow (`Nerf`) counters displayed beside weapon titles.
- **Data-Center Comparator, Tier List & Event Templates**
  - Logo-based searchable weapon picker, Smart Comparator overall verdict, 6-stat radar overlay, 10-shot spread line comparison, stud falloff comparison chart, and head-to-head table.
  - Tier List with hover telemetry cards, Event / Battlepass / Bundle template pages with custom themes, Discord text export, and 2x PNG frame export.
- **Serverless Screenshot OCR & Catalog Photo Matcher (Vercel + Local)**
  - Serverless Node.js digit-recognition OCR (`/api/analyze-image`) combining `sharp`, `tesseract.js`, an exported Hypershot MLP Glyph Classifier (`digitMlpModel.json`), HSV 10-bar yellow spread detection, and a ramp-plateau solver (authenticated Admin-only).
  - Strict 1-to-1 `hsvalues.com` weapon photo & rarity matcher (`/api/weapon-image`, `/api/weapon-images/sync`) mirrored across Rust (`rust-engine/src/matcher.rs`) and Node.js (`src/lib/server/weaponCatalog.ts`).

## Security Architecture (Admin vs Visitor)

The app separates public read-only visitors from admin mutations:

- **Visitor Mode (Default)**: Real-time read-only access to Firestore (`weapons`, `templatePages`, `appConfig/calibration`). All admin buttons (`+ Add Weapon`, `Edit`, `Delete`, `Nerf/Buff`, `Import`, `Calibration`, template creation/editing) are hidden from the UI and blocked server-side.
- **One-Time 16-Character Cryptographic Admin Code**:
  - Verified server-side in constant time via `crypto.scryptSync` (`N=16384, r=8, p=1`) + `crypto.timingSafeEqual` against a salted hash stored only in Vercel Secret environment variables (`ADMIN_CODE_HASH`).
  - **Single-Use Atomic Expiration**: On first valid sign-in, the code fingerprint is atomically claimed in Firestore (`_adminSecurity/consumedCodes/{fingerprint}`, `exists: false`) across all serverless instances so a used or exposed code immediately expires and can never be replayed. Rotate to a fresh one-time 16-char code anytime via `node scripts/rotate-admin-code.mjs --push-vercel`.
  - Login performs an ephemeral **ECDH P-256** key exchange (`/api/admin/challenge`) + **HKDF-SHA256** key derivation so the code never travels in plaintext inside the request body, protected by cross-instance brute-force lockouts (`_adminSecurity/lockouts`).
  - Successful verification issues an **AES-256-GCM sealed `__Host-hs_admin_sess` (`HttpOnly; Secure; SameSite=Strict; Path=/`) cookie** (30-day persistence) backed by a server-side session registry (`_adminSecurity/activeSession`) for instant global revocation on sign-out.
- **AES-256-GCM Payload Encryption + HMAC-SHA256 Request Authentication**:
  - Every `/api/admin/login` and `/api/admin/mutate` request derives fresh per-request 256-bit `encKey` and `macKey` via **HKDF-SHA256** using a random 144-bit CSPRNG nonce.
  - Payloads are encrypted with **AES-256-GCM** (random 96-bit IV, 128-bit auth tag, AAD bound to `METHOD:PATH:TIMESTAMP:NONCE`).
  - Requests are authenticated with **HMAC-SHA256** (`X-HS-Timestamp`, `X-HS-Nonce`, `X-HS-Signature`, `X-HS-Requested-With`, `Sec-Fetch-Site`, and `Origin`/`Host` verification) verified in constant time with a `+/- 60s` timestamp skew window and distributed atomic nonce replay protection (`_adminSecurity/replays`).
- **Firestore Security Rules (`firestore.rules`) & Browser Hardening (`vercel.json`)**:
  - Public `allow read: if true` on catalog collections; writes and `_adminSecurity/**` are strictly locked to the dedicated server-only Firebase Admin service UID with field whitelisting (`hasOnly`), HTTPS/raster-only image URL checks (blocking `http://`, private IPs, and `data:image/svg+xml`), prototype-pollution stripping, and strict `Content-Security-Policy` headers.

## Project Structure

```text
src/
  app/
    page.tsx                   # Main UI (Dashboard, Stat Ranking, Inspect, Compare, Tier List, Calibration)
    globals.css                # Tokenized Obsidian & Glacier themes
    api/admin/
      challenge/route.ts       # Ephemeral ECDH P-256 handshake
      login/route.ts           # AES-256-GCM + HMAC-SHA256 + scrypt 16-char code auth
      session/route.ts         # HttpOnly session verification
      logout/route.ts          # Cookie revocation
      mutate/route.ts          # Encrypted & signed Firestore write gateway
  components/
    AdminCodeModal.tsx         # 16-char cryptographic admin sign-in modal
    InputModal.tsx             # Weapon form, Misc archetype picker, Rarity picker, Discord parser
    NerfBuffModal.tsx          # Cloned Buff/Nerf patch editor with live stat diffs
    SpreadChart.tsx            # 10-bar vertical spread visualization
    TelemetryCharts.tsx        # Radar, spread curve, and stud falloff charts
    TemplateModal.tsx          # Event / Battlepass / Bundle template creator
    WeaponLogoPicker.tsx       # Searchable logo-only weapon picker
  lib/
    engine.ts                  # Typed Rust WebAssembly bridge
    clientCrypto.ts            # Browser Web Crypto (ECDH, HKDF, AES-256-GCM, HMAC-SHA256)
    firebase.ts                # Firestore real-time readers + encrypted mutation dispatchers
    server/
      security.ts              # Server cryptographic primitives, replay guard, rate limiter
      firestoreAdmin.ts        # Server-only Firestore REST writer
rust-engine/                   # Rust scoring core (compiled to public/hypershot_engine.wasm + local Axum server)
firestore.rules                # Cloud Firestore security rules
vercel.json                    # Vercel build config and security headers
```

## Local Development

### Prerequisites

- Node.js `>= 20`
- Rust toolchain + `wasm32-unknown-unknown` target (only required when editing `rust-engine/`)
- Python 3 + scikit-learn / OpenCV (optional, only for local screenshot OCR)

### Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure server-only secrets in `.env.local` (see `.env.example`):
   - `ADMIN_CODE_HASH` (`scrypt$<32-hex-salt>$<64-hex-hash>`)
   - `SERVER_MASTER_KEY` (64 hex chars / 256-bit key)
   - `FIREBASE_WEB_API_KEY`
   - `FIREBASE_ADMIN_EMAIL`
   - `FIREBASE_ADMIN_PASSWORD`
3. Run tests and build WebAssembly (if Rust files were modified):
   ```bash
   npm test
   npm run build:wasm
   ```
4. Start the local Next.js + Rust dev server:
   ```bash
   npm run dev
   ```

## Deployment (Vercel & Firebase)

- **Vercel**: Set the 5 secrets in Vercel Project Settings -> Environment Variables (as Secret type), then deploy:
  ```bash
  npx -y vercel@latest deploy --prod --yes
  ```
- **Firebase Rules & Indexes**:
  ```bash
  npx -y firebase-tools@latest deploy --only firestore --project hypershot-weapon-analyzer
  ```
