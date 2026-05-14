# The Stacks

A living ranking of your fantasy & sci-fi series. Built with React + Vite, persisted to localStorage, hosted on Netlify.

## Run locally

```bash
npm install
npm run dev
```

Opens at http://localhost:5173. Hot reload as you edit.

## Build for production

```bash
npm run build
```

Output goes to `dist/`. You can preview the production build with `npm run preview`.

## Deploy to Netlify

### Option A: Connect a GitHub repo (recommended)

1. Push this folder to a new GitHub repo.
2. On Netlify: **Add new site → Import an existing project → GitHub → pick the repo.**
3. Build settings should auto-detect from `netlify.toml`:
   - Build command: `npm run build`
   - Publish directory: `dist`
4. Click Deploy. First deploy takes ~1 minute.

Every push to `main` will auto-rebuild.

### Option B: Drag & drop the built folder

1. `npm run build`
2. Go to https://app.netlify.com/drop and drag the `dist/` folder onto the page.

You'll get a `random-name.netlify.app` URL immediately. You can rename it in site settings.

## Add to your phone's home screen

Once deployed, open the site in Safari (iOS) or Chrome (Android), then:

- **iOS**: Share button → "Add to Home Screen"
- **Android**: ⋮ menu → "Add to Home screen" or "Install app"

You'll get an app icon and a near-native, full-screen experience.

## Project structure

```
the-stacks/
├── index.html              # HTML shell with PWA meta tags
├── package.json            # Dependencies (React, Vite, lucide-react)
├── vite.config.js          # Vite config
├── netlify.toml            # Build + redirects + headers
├── public/
│   ├── manifest.webmanifest  # PWA manifest
│   ├── icon.svg              # Browser favicon
│   ├── icon-192.png          # Home-screen icon (Android, iOS)
│   ├── icon-512.png          # Large icon
│   └── icon-512-maskable.png # Adaptive icon (Android)
└── src/
    ├── main.jsx            # React entry point
    └── BookRanker.jsx      # The whole app (single file for now)
```

## Data & backups

Your rankings are stored in browser localStorage under the key `the-stacks:v2`. This means:

- Data persists across page reloads on the same browser.
- Data does **not** sync between devices or browsers.
- Clearing browser data wipes the app.

**Export JSON regularly** from the Rankings view — it's your real backup. You can import it back via the Import tab.
