import { Config } from '../constants/config';

// Fire-and-forget crash telemetry. Raw fetch (not apiClient) on purpose:
// a dying JS runtime shouldn't depend on axios interceptors or an auth
// token, and the endpoint is public/throttled for exactly this reason.
// Every failure path is swallowed — reporting must never crash the app.

let inFlight = false;

export function reportAppError(
  kind: 'js-fatal' | 'error-boundary' | 'unhandled-rejection',
  error: unknown,
  extra?: { screen?: string }
) {
  try {
    if (inFlight) return;
    inFlight = true;
    const err = error instanceof Error ? error : new Error(String(error || ''));
    void fetch(`${Config.API_BASE_URL}/app-release/report-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        kind,
        message: err.message?.slice(0, 2000),
        stack: err.stack?.slice(0, 6000),
        app_version: Config.appVersion,
        screen: extra?.screen,
      }),
    })
      .catch(() => {})
      .finally(() => {
        inFlight = false;
      });
  } catch {
    inFlight = false;
  }
}

// Global JS error hook — catches unhandled exceptions that would kill the
// app silently (Hermes red box in dev, instant death in release).
export function installGlobalErrorReporter() {
  try {
    const anyGlobal = globalThis as unknown as {
      ErrorUtils?: {
        getGlobalHandler?: () => (e: unknown, isFatal?: boolean) => void;
        setGlobalHandler?: (h: (e: unknown, isFatal?: boolean) => void) => void;
      };
    };
    const utils = anyGlobal.ErrorUtils;
    if (!utils?.getGlobalHandler || !utils?.setGlobalHandler) return;
    const previous = utils.getGlobalHandler();
    utils.setGlobalHandler((error, isFatal) => {
      if (isFatal !== false) reportAppError('js-fatal', error);
      previous?.(error, isFatal);
    });
  } catch {}
}
