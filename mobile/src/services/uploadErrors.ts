/**
 * Multipart-upload transport classification.
 *
 * nginx answers a poisoned keep-alive upload socket with a bare 400 and an
 * EMPTY body. Laravel's real 400s are JSON and always carry a message. The
 * bare one is a transport artifact — retrying it on a fresh socket can
 * succeed — while the JSON one is a definitive server rejection.
 */
type UploadErrorLike = {
  response?: { status?: number; data?: unknown };
  code?: string;
  message?: string;
};

export const isEmptyTransport400 = (err: UploadErrorLike | null | undefined): boolean => {
  if (err?.response?.status !== 400) return false;
  const data = err.response.data as { message?: unknown } | string | null | undefined;
  if (
    data &&
    typeof data === 'object' &&
    typeof (data as { message?: unknown }).message === 'string' &&
    String((data as { message?: unknown }).message).trim() !== ''
  ) {
    return false;
  }
  return true;
};

/** True when the multipart body never produced a definitive application
 *  verdict, so a durable outbox row must be kept for a later replay. */
export const uploadNeverGotVerdict = (err: UploadErrorLike | null | undefined): boolean =>
  !err?.response || isEmptyTransport400(err);

/** Retryable status/upload transport statuses. 409 is included for engine
 *  re-establishment races, matching the status-post pipeline semantics. */
export const retryableStatusUploadError = (err: UploadErrorLike | null | undefined): boolean =>
  !err?.response ||
  isEmptyTransport400(err) ||
  [408, 409, 425, 429, 500, 502, 503, 504].includes(err.response?.status ?? 0);
