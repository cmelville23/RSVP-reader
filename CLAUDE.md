# CLAUDE.md — SpeederReader (RSVP-reeder)

This file provides guidance for AI assistants working in this codebase.

---

## Project Overview

**SpeederReader** is a cross-platform speed reading application built with Expo/React Native and TypeScript. It displays text one word at a time using the RSVP (Rapid Serial Visual Presentation) technique, supports PDF, EPUB, HTML, Markdown, and plaintext formats, and runs on iOS, Android, and web.

**Core design values:**
- No analytics or telemetry — user privacy is non-negotiable
- All document processing is on-device (no server uploads)
- Fast to load, easy to use, no friction, no distractions

---

## Technology Stack

| Layer | Technology |
|-------|-----------|
| Framework | Expo SDK 52 + React Native 0.76.3 |
| Language | TypeScript 5.3.3 (strict mode) |
| Navigation | React Navigation v7 (Stack) |
| Web target | react-native-web 0.19.13 |
| PDF parsing | PDF.js v3 (via CDN in WebView) |
| EPUB parsing | JSZip v3 (via CDN in WebView) |
| Storage | @react-native-async-storage/async-storage |
| Localization | expo-localization + custom i18n |
| Hosting | Ampt (static CDN) |
| Bundler | Metro with CSS support |

---

## Repository Layout

```
RSVP-reeder/
├── App.tsx                      # Root: navigation stack + context providers
├── app.json                     # Expo config (bundle IDs, plugins, splash)
├── package.json                 # Dependencies and npm scripts
├── tsconfig.json               # TypeScript config (strict, @/* alias)
├── babel.config.js             # Babel preset (expo)
├── metro.config.js             # Metro bundler (CSS enabled)
│
├── src/
│   ├── screens/
│   │   ├── HomeScreen.tsx       # File upload, Gutenberg search, WPM settings (~896 lines)
│   │   ├── HomeScreen.web.tsx   # Web-specific home screen variant
│   │   └── ReaderScreen.tsx     # RSVP reader interface (~1,073 lines)
│   ├── components/
│   │   └── Logo.tsx             # Archimedean spiral SVG logo
│   ├── contexts/
│   │   ├── LanguageContext.tsx  # i18n state (en/es), auto-detects locale
│   │   └── ThemeContext.tsx     # Light/dark theme state
│   └── utils/
│       ├── pdfParser.ts         # PDF & EPUB parsing via WebView postMessage
│       ├── textParser.ts        # Plain text, HTML, Markdown parsing
│       ├── progress.ts          # Reading position persistence (AsyncStorage)
│       ├── gutenberg.ts         # Project Gutenberg API (Gutendex)
│       ├── i18n.ts              # Translation strings + helpers
│       └── theme.ts             # Color palettes (light/dark)
│
├── ampt-backend/
│   ├── package.json            # Ampt static hosting config
│   └── static/                 # Built web output (git-ignored)
│
├── assets/                     # App icons, splash, favicon
├── markdown/                   # FEATURES.md, CONTRIBUTING.md, index.md
└── docs/                       # Additional docs
```

---

## Development Commands

```bash
npm start            # Start Expo dev server (choose platform interactively)
npm run web          # Open in web browser
npm run ios          # Open in iOS simulator
npm run android      # Open in Android emulator

npm run build:web    # Export static web build → ampt-backend/static/
npm run deploy:prod  # Build + deploy to Ampt production
```

> There is no test runner configured. Manual testing on web and native is the current approach.

---

## Key Architecture Patterns

### Platform-Specific Files
Metro resolves `.web.tsx` and `.native.tsx` extensions automatically. Use these for platform-divergent logic. Example: `HomeScreen.web.tsx` handles URL-based PDF parsing; `HomeScreen.tsx` uses DocumentPicker + FileSystem.

### Path Alias
`@/*` resolves to `src/*` (configured in `tsconfig.json`). Prefer this over relative imports from outside `src/`.

### Navigation Types
```typescript
// App.tsx
type RootStackParamList = {
  Home: undefined;
  Reader: {
    words: WordEntry[];
    fileName: string;
    numPages: number;
    initialWordIndex?: number;
    initialPage?: number;
  };
};
```

### Document Parsing Pipeline
PDF and EPUB files are parsed inside an invisible `WebView` using PDF.js and JSZip loaded from CDN. Communication follows a postMessage protocol:

- **Into WebView:** `PARSE_PDF` / `PARSE_EPUB` (base64) / `PARSE_PDF_URL` (web-only)
- **Out of WebView:** `READY` → `PROGRESS` (0–100%) → `DONE` (pages array + numPages) / `ERROR`

The `buildWordList()` function in `pdfParser.ts` then converts page text arrays into `WordEntry[]`.

### Reading Progress
```typescript
// Storage key pattern: sr_progress:{fileKey}
interface SavedProgress {
  wordIndex: number;  // Position in word array
  page: number;       // 1-indexed page number
}
```
Utility functions: `loadProgress()`, `saveProgress()`, `clearProgress()` in `src/utils/progress.ts`.

### Contexts
Both contexts (Language, Theme) auto-detect system preferences on first launch and persist user overrides to AsyncStorage (`@sr_lang`, `@sr_theme`).

---

## Data Models

```typescript
// Word-level unit for RSVP display
interface WordEntry {
  word: string;
  page: number;  // 1-indexed
}

// Project Gutenberg search result
interface GutenbergBook {
  id: number;
  title: string;
  authors: { name: string; birth_year?: number; death_year?: number }[];
  download_count: number;
  formats: Record<string, string>;  // MIME type → URL
}
```

---

## External Dependencies

| Service | URL | Purpose |
|---------|-----|---------|
| Gutendex | `https://gutendex.com/books/` | Gutenberg metadata search |
| PDF.js CDN | `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/` | PDF parsing in WebView |
| JSZip CDN | `https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/` | EPUB unzipping in WebView |
| Dictionary.com | `https://www.dictionary.com/browse/{word}` | Word lookup |

---

## Code Style Conventions

- **Functional components** only — no class components
- **TypeScript strict mode** — no `any`, no implicit returns
- **StyleSheet.create()** for all styles (no inline style objects in JSX)
- **PascalCase** for components and types; **camelCase** for functions and variables
- **AsyncStorage keys** use `sr_` prefix (e.g., `sr_progress:`, `@sr_lang`, `@sr_theme`)

### Typical File Structure
```typescript
// 1. Imports (React, RN, third-party, local)
// 2. Type definitions / interfaces
// 3. Constants
// 4. Subcomponents (if any)
// 5. Main component (default export)
// 6. StyleSheet.create() at the bottom
```

### State Management
- React Context for global state (language, theme)
- `useState` for local UI state
- `useCallback` for memoized event handlers
- `useRef` for values that shouldn't trigger re-renders (scroll offsets, timer refs)

---

## The RSVP Reader Logic (ReaderScreen.tsx)

Key behavioral details:
- **ORP (Optimal Recognition Point):** Each word is split so its key letter is highlighted in gold (`#C8A951`). ORP position ≈ 30% into the word.
- **WPM range:** 50–750 WPM, adjustable in ±25 steps while reading.
- **Flow Mode:** Pauses are extended for punctuation (commas +20%, periods +60%) and long words (>8 chars +20%). Minimum interval is always enforced.
- **Context strip:** 5-line sliding window of surrounding text shown below the focal word.
- **Word navigation:** ← / → arrows step one word; larger skip buttons jump by context window size.
- **Dictionary lookup:** Opens Dictionary.com in a new tab on web, or an in-app WebView modal on native.

---

## Theme Colors

| Token | Light | Dark |
|-------|-------|------|
| Background (Home) | `#F4F1EA` | `#18100A` |
| Background (Reader) | `#F4F1EA` | `#0d0d1a` |
| Accent / ORP gold | `#C8A951` | `#C8A951` |
| Primary text | `#1a1a1a` | `#e8e0d5` |
| Muted text | `#999` | `#666` |

---

## Contribution Guidelines

- Keep PRs focused on a single concern.
- Match existing code style (TypeScript, functional components, hooks).
- Test changes on both **web** (`npm run web`) and **native** (`npm run ios` or `npm run android`) when applicable.
- **Never add analytics, tracking, or telemetry** — this is a hard constraint.
- Avoid adding unnecessary dependencies; prefer on-device solutions.

---

## Deployment

```bash
# 1. Build web output
npm run build:web   # → ampt-backend/static/

# 2. Deploy to production
cd ampt-backend
ampt deploy production
```

Hosted at: `https://app.speederreader.org/`

Ampt config lives in `ampt-backend/package.json` under the `"ampt"` key.
