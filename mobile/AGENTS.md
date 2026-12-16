This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

## «الوضع الداكن» — dark mode is app-wide, not chat-only

Every screen, sheet, and component ships a dark variant. The single palette
is `ChatDark` in `src/constants/theme.ts` — NEVER introduce new dark hexes;
extend `ChatDark` instead. Rules that keep the rollout consistent:

- Read the mode with `useDarkMode()` (`src/hooks/useDarkMode.ts`) — it
  wraps `useSyncExternalStore` over `wallpaperPrefs`, so flips apply live
  with zero light-flash. In non-React code (class components, module
  helpers) use `wallpaperPrefs.getCachedMode() === 'waDark'`.
- Pattern: keep the light `styles` untouched, append a `dl`/`d`
  `StyleSheet.create` block at the end of the file, then apply
  `dark && dl.<key>` (or `cond && (dark ? dl.k : styles.k)` for
  conditional styles) at every JSX site that carries a neutral color.
- Hierarchy: canvas `ChatDark.bg` → cards/surfaces `ChatDark.surface` →
  inset inputs `ChatDark.insetBg`/`surfaceAlt` → borders
  `ChatDark.hairline` → text `text`/`textSub`/`meta`.
- Keep semantic colors (primary greens, danger, warning, brand header
  gradient) and `#FFFFFF` text on colored chips as-is — they read on dark.
- Pastel icon chip backgrounds become the same hue at ~14-18% alpha
  (`rgba(r,g,b,0.16)`), not a gray.
- `sara@carebot.com` defaults to dark via `DARK_BY_DEFAULT` in
  `src/services/wallpaperPrefs.ts`; everyone else toggles it in
  Profile → تفضيلات العرض → «الوضع الداكن».
