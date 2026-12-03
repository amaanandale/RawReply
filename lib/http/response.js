import { logSystemError, ERROR_CATEGORIES, ERROR_SEVERITIES } from "../monitoring/error-logger.js";

/**
 * Shared JSON API response helpers with safe internal error logging.
 */
export function ok(data = {}, status = 200) {
  return Response.json(data, { status });
}

export function created(data = {}) {
  return Response.json(data, { status: 201 });
}

export function badRequest(message = "Bad request", extra = undefined) {
  return Response.json(
    extra ? { error: message, ...extra } : { error: message },
    { status: 400 }
  );
}

export function unauthorized(message = "Unauthorized") {
  return Response.json({ error: message }, { status: 401 });
}

export function forbidden(message = "Forbidden") {
  return Response.json({ error: message }, { status: 403 });
}

export function notFound(message = "Resource not found") {
  return Response.json({ error: message }, { status: 404 });
}

export function tooManyRequests(message = "Too many requests. Please wait.", retryAfterSeconds = null) {
  const headers = retryAfterSeconds ? { "Retry-After": String(retryAfterSeconds) } : undefined;
  return Response.json({ error: message }, { status: 429, headers });
}

/**
 * Logs full internal diagnostics via console + system_errors while returning a safe
 * non-leaky 500 JSON response to clients (never exposes raw Postgres errors or stack traces).
 */
export function serverError(
  err,
  {
    category = ERROR_CATEGORIES.INTERNAL,
    endpoint = "unknown",
    organizationId = null,
    safeMessage = "An unexpected server error occurred. Please try again.",
  } = {}
) {
  const errMsg = err instanceof Error ? err.message : String(err || "Unknown server error");
  console.error(`[API 500] ${endpoint}:`, errMsg);

  logSystemError({
    category,
    severity: ERROR_SEVERITIES.ERROR,
    organizationId,
    endpoint,
    error: err instanceof Error ? err : new Error(errMsg),
    safeMessage: `${endpoint}: ${safeMessage}`,
  }).catch(() => {});

  return Response.json({ error: safeMessage }, { status: 500 });
}
