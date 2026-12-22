# Firebase Setup & Deployment Guide

This guide walks through setting up the serverless Firebase backend for **BH-mtg** (Firebase Hosting + Cloud Firestore + Google Sign-In) with our **strict email whitelist** so only your invited friends can sign in or access any data.

> **Do you need Firebase for local development?**
> **No!** If you omit the `VITE_FIREBASE_*` variables (no `.env.local` file), the app automatically runs in **Local Dev Mode** using browser storage and a local mock profile. Follow this guide when you are ready to deploy the shared multiplayer app for your friend group.

> **Windows PowerShell Note:** If PowerShell blocks `.ps1` scripts on your machine, always use **`npm.cmd`**, **`npx.cmd`**, and **`firebase.cmd`** instead of bare `npm`, `npx`, and `firebase`.

---

## Prerequisites

1. A Google account with access to the [Firebase Console](https://console.firebase.google.com/).
2. Node.js (LTS) installed locally.
3. Firebase CLI installed globally:
   ```powershell
   npm.cmd install -g firebase-tools
   ```
4. Dependencies installed in the repo root:
   ```powershell
   npm.cmd install
   ```

> **Cost Note:** For a private pod of 5–10 friends, Hosting, Google Auth, and Firestore usage fit comfortably within Firebase's free **Spark** plan.

---

## Step 1: Open Project `BH-MTG` & Get Your Web App Config

Your Firebase project **`BH-MTG`** (Project Number / Messaging Sender ID: **`526414604293`**) is already created. Now grab its exact lowercase **Project ID** and Web App credentials:

1. Open the [Firebase Console](https://console.firebase.google.com/) and select project **`BH-MTG`** (Project Number `526414604293`).
2. Open **Project Settings** (gear icon in the top-left sidebar) -> **General** tab.
3. Under **Your project**, verify the exact lowercase **Project ID** (for example, `bh-mtg`, or `bh-mtg-xxxxx` if Firebase appended a unique suffix). You will use this exact lowercase ID in both `.firebaserc` and `.env.local`.
4. Scroll down to **Your apps**:
   - If you have not registered a Web App yet, click the **Web (`</>`)** icon, enter nickname `bh-mtg-web`, leave "Also set up Firebase Hosting" unchecked (this repo already includes `firebase.json`), and click **Register app**.
   - In the **SDK setup and configuration** (`firebaseConfig`) block, copy:
     - **`apiKey`** -> `VITE_FIREBASE_API_KEY`
     - **`appId`** -> `VITE_FIREBASE_APP_ID`
     - Confirm **`projectId`**, **`authDomain`**, **`storageBucket`**, and **`messagingSenderId`** (`526414604293`).

---

## Step 2: Enable Google Sign-In

1. In the Firebase Console sidebar, go to **Build -> Authentication** and click **Get started**.
2. Open the **Sign-in method** tab, click **Google**, and toggle **Enable**.
3. Select a **Project support email** (your email) and click **Save**.
4. Open **Authentication -> Settings -> Authorized domains** and verify that:
   - `localhost` is listed (for testing Firebase locally), and
   - Your Firebase Hosting domains (`<project-id>.web.app` and `<project-id>.firebaseapp.com`) are listed. Add any custom domain here later if you attach one.

---

## Step 3: Create the Cloud Firestore Database

1. In the Firebase Console sidebar, go to **Build -> Firestore Database** and click **Create database**.
2. Choose the **Standard** edition and select the region closest to your friend group (e.g., `us-central1` or `us-east1`).
3. Start in **Production mode** (default deny-all). We will deploy our strict whitelist rules from `firestore.rules` in the next step.

---

## Step 4: Verify `.firebaserc` & Deploy Firestore Rules & Indexes

1. Open `.firebaserc` in the project root (pre-populated with `"default": "bh-mtg"`; `.firebaserc.example` is also provided as a template).
2. Confirm `"default"` matches your **exact lowercase Project ID** from Step 1 (update it if Firebase appended a suffix such as `bh-mtg-12345`):
   ```json
   {
     "projects": {
       "default": "bh-mtg"
     }
   }
   ```
3. Sign in to the Firebase CLI:
   ```powershell
   firebase.cmd login
   ```
4. Deploy `firestore.rules` and `firestore.indexes.json`:
   ```powershell
   firebase.cmd deploy --only firestore:rules,firestore:indexes
   ```

### What `firestore.rules` Enforces
- **`isWhitelisted()` helper:** Verifies `request.auth != null`, `request.auth.token.email != null`, `request.auth.token.email_verified == true`, and that the document `/databases/$(database)/documents/whitelist/$(request.auth.token.email.lower())` exists.
- **Strict Collection Gating:** Every operational collection requires `isWhitelisted()`:
  - `users` (whitelisted read; users write only their own profile)
  - `decks` (shared read across whitelisted pod; write/delete only by `ownerUid`)
  - `rooms` (whitelisted read/create/update; delete only by `hostUid`)
  - `rooms/{roomId}/privateViews/{playerId}` (read only by `request.auth.uid == playerId` or the room's `hostUid`; write only by `hostUid`)
  - `rooms/{roomId}/actions/{actionId}` (create only by `senderUid == request.auth.uid`; update/delete only by `hostUid`)
  - `matches` (whitelisted read/create; update/delete only by `recordedByUid`)
  - `stats` (whitelisted read/write)
- **Self-Check Only on `whitelist/{emailId}`:** A signed-in user can `get` **only** their own lowercase email document (`request.auth.token.email.lower() == emailId`) so the app can verify access cleanly after Google Sign-In. **`list`, `create`, `update`, and `delete` are denied for all clients**—nobody can enumerate the whitelist or modify it from the browser; manage entries solely via Firebase Console or Admin SDK.
- **Default Deny Fallback:** Any unmatched Firestore path is denied (`match /{document=**}`).
- **Composite Indexes (`firestore.indexes.json`):** Pre-creates the required indexes for `matches` ordered by `completedAt` descending and `decks` filtered by `ownerUid` + ordered by `updatedAt` descending.

---

## Step 5: Manage the Strict Email Whitelist

Access is enforced at **two layers**: the authoritative `whitelist` collection in Firestore (server-enforced by `firestore.rules`) and an optional client-side pre-check (`VITE_ALLOWED_EMAILS`).

### 5.1 Add Friends in Firestore Console (Required — Authoritative Security Boundary)
1. In the Firebase Console, open **Build -> Firestore Database -> Data**.
2. Click **Start collection** and enter Collection ID: **`whitelist`**.
3. Add one document per allowed friend (don't forget to add **your own** email first!):
   - **Document ID:** The friend's exact Google email address in **all lowercase** (for example: `ben@gmail.com`).
     > **CRITICAL:** The Document ID **must be lowercase** because `firestore.rules` checks `request.auth.token.email.lower()`. Mixed-case IDs like `Ben@gmail.com` will fail permission checks!
   - **Recommended Document Fields** (for your own bookkeeping):
     - `email` (`string`): `ben@gmail.com`
     - `name` (`string`): `Ben`
     - `role` (`string`): `admin` or `member`
     - `addedAt` (`string` or `timestamp`): e.g., `2026-01-01`
4. Click **Save**, then click **Add document** inside `whitelist` for each additional friend.

### 5.2 Revoking Access
- Simply delete that user's `whitelist/{lowercase_email}` document in Firestore Console. Their Firestore reads/writes are blocked immediately on the very next request.

### 5.3 Client-Side Fast Gate (`VITE_ALLOWED_EMAILS`)
- In `.env.local`, you can also list the same comma-separated lowercase emails in `VITE_ALLOWED_EMAILS`:
  ```env
  VITE_ALLOWED_EMAILS=ben@gmail.com,friend1@gmail.com,friend2@gmail.com
  ```
- **How both work together:**
  - `whitelist/{lowercase_email}` in Firestore + `firestore.rules` is the **real security boundary** (cannot be bypassed by modifying client code).
  - `VITE_ALLOWED_EMAILS` is an optional fast client-side check at the Auth Gate. Keep it in sync when adding/removing friends, or leave it blank if you prefer managing the whitelist exclusively in the Firestore Console without rebuilding the frontend.

---

## Step 6: Configure `.env.local` from `.env.example`

1. Copy `.env.example` to `.env.local` (already listed in `.gitignore`—never commit `.env.local`):
   ```powershell
   Copy-Item .env.example .env.local
   ```
2. Open `.env.local`. Project **`BH-MTG`** defaults (`VITE_FIREBASE_MESSAGING_SENDER_ID=526414604293` and `bh-mtg` placeholders) are pre-filled—paste your Web App **`apiKey`** and **`appId`** from Step 1, confirm the exact lowercase **`projectId`** (and matching `authDomain` / `storageBucket` if Firebase added a suffix), and add your whitelisted friend emails:

```env
# Firebase Web App Config (Project: BH-MTG, Project Number: 526414604293)
# Copy apiKey and appId from Firebase Console -> Project Settings -> General -> Your apps
VITE_FIREBASE_API_KEY=paste-your-web-app-api-key-here
VITE_FIREBASE_AUTH_DOMAIN=bh-mtg.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=bh-mtg
VITE_FIREBASE_STORAGE_BUCKET=bh-mtg.firebasestorage.app
VITE_FIREBASE_MESSAGING_SENDER_ID=526414604293
VITE_FIREBASE_APP_ID=paste-your-web-app-app-id-here

# Optional client-side comma-separated lowercase email allowlist
# (Firestore whitelist/{lowercase_email} documents are still REQUIRED!)
VITE_ALLOWED_EMAILS=ben@gmail.com,friend1@gmail.com

# Optional production CORS proxy for one-click Archidekt URL imports (see Step 7)
VITE_ARCHIDEKT_PROXY_URL=
```

3. Verify locally against live Firebase:
   ```powershell
   npm.cmd run dev
   ```
   Sign in with your whitelisted Google account to confirm auth + Firestore access work cleanly, and optionally test with a non-whitelisted account to verify access is blocked.

---

## Step 7: Optional Production Archidekt CORS Proxy

- **In Local Development (`npm.cmd run dev`):** Vite proxies `/api/archidekt` strictly for numeric deck API paths (`/decks/\d+`) to `https://archidekt.com/api`, so Archidekt URL imports work out of the box without acting as an open proxy.
- **In Production (Static Firebase Hosting):** Archidekt's public API does not return browser CORS headers for third-party web origins.
  - **Zero-setup option (always works):** Friends can use the **Paste Archidekt Text** import tab in the Deckbuilder (Export -> Text from Archidekt, preserving custom categories and commanders).
  - **Optional one-click URL import in production:** Deploy a tiny read-only CORS proxy (for example, on the free Cloudflare Workers tier) restricted to your Firebase Hosting origin, then set `VITE_ARCHIDEKT_PROXY_URL` in `.env.local` (e.g., `https://archidekt-proxy.your-subdomain.workers.dev`) before building.

<details>
<summary>Example 20-line Cloudflare Worker for <code>VITE_ARCHIDEKT_PROXY_URL</code></summary>

```js
export default {
  async fetch(request) {
    const allowedOrigin = "https://your-project-id.web.app";
    const url = new URL(request.url);

    // Only proxy read-only Archidekt deck API requests
    if (request.method !== "GET" || !/^\/decks\/\d+\/?$/.test(url.pathname)) {
      return new Response("Not Found", { status: 404 });
    }

    const upstream = await fetch(`https://archidekt.com/api${url.pathname}`, {
      headers: { Accept: "application/json" },
    });

    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": allowedOrigin,
      },
    });
  },
};
```

</details>

---

## Step 8: Build & Deploy to Firebase Hosting

Because Vite bakes `VITE_*` variables from `.env.local` into the static bundle at build time, always re-run `npm.cmd run build` after updating `.env.local`.

```powershell
# 1. Verify types and tests
npm.cmd run typecheck
npm.cmd run test

# 2. Build production bundle into dist/
npm.cmd run build

# 3. Deploy Hosting + Firestore rules & indexes
firebase.cmd deploy
```

For quick frontend-only updates when rules/indexes haven't changed:
```powershell
npm.cmd run build
firebase.cmd deploy --only hosting
```

After deployment completes, Firebase prints your live URL (`https://<project-id>.web.app`). Share it with your whitelisted friends!

---

## Troubleshooting

| Symptom | Likely Cause & Fix |
| :--- | :--- |
| **`Missing or insufficient permissions` after Google Sign-In** | Check Firestore `whitelist` collection: the Document ID **must be strictly lowercase** and match your Google account's primary verified email. Also confirm `firestore.rules` was deployed (`firebase.cmd deploy --only firestore:rules`). |
| **`auth/unauthorized-domain` popup error** | Add your current hostname under Firebase Console -> Authentication -> Settings -> Authorized domains. |
| **App still shows Local Dev Mode** | Ensure `.env.local` exists in the repo root with all `VITE_FIREBASE_*` keys populated, and restart `npm.cmd run dev` (or re-run `npm.cmd run build` before deploying). |
| **Archidekt URL import fails in production** | Expected when `VITE_ARCHIDEKT_PROXY_URL` is blank. Use **Paste Archidekt Text** import, or configure the optional CORS proxy in Step 7. |
| **PowerShell says `.ps1 cannot be loaded because running scripts is disabled`** | Use `npm.cmd`, `npx.cmd`, and `firebase.cmd` instead of bare `npm`, `npx`, and `firebase`. |
| **Query requires an index error in console** | Run `firebase.cmd deploy --only firestore:indexes` and wait a minute for Firestore to finish building the index. |
