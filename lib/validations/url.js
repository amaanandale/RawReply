const DANGEROUS_SCHEME_REGEX = /(?:^|[\s(<"'])(javascript|data|vbscript|file):/i;
const CANDIDATE_URL_REGEX = /(?:https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|[a-z0-9-]+\.[a-z]{2,}(?:\/[^\s<>"']*)?)/gi;

/**
 * Validates that an isolated URL string uses strictly http: or https: and parses cleanly.
 */
export function isSafeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim().replace(/[),.!?]+$/, "");
  if (!trimmed || DANGEROUS_SCHEME_REGEX.test(trimmed)) return false;

  const normalized = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.toLowerCase().startsWith("www.")
    ? `https://${trimmed}`
    : null;

  if (!normalized) return false;

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return Boolean(parsed.hostname && parsed.hostname.includes("."));
  } catch {
    return false;
  }
}

/**
 * Validates all links embedded in a DM or public reply template.
 * Rejects dangerous protocols (javascript:, data:, vbscript:, file:) and malformed http(s) URLs.
 */
export function validateSafeMessageLinks(text) {
  if (!text || typeof text !== "string") {
    return { valid: true };
  }

  if (DANGEROUS_SCHEME_REGEX.test(text)) {
    return {
      valid: false,
      error: "Unsafe link protocol detected. Only valid http:// or https:// URLs are allowed.",
    };
  }

  const explicitHttpMatches = text.match(/https?:\/\/[^\s<>"']*/gi) || [];
  for (const rawMatch of explicitHttpMatches) {
    if (!isSafeHttpUrl(rawMatch)) {
      return {
        valid: false,
        error: "Malformed URL detected in message text. Please enter a valid http:// or https:// URL.",
      };
    }
  }

  const wwwMatches = text.match(/\bwww\.[^\s<>"']*/gi) || [];
  for (const rawMatch of wwwMatches) {
    if (!isSafeHttpUrl(rawMatch)) {
      return {
        valid: false,
        error: "Malformed URL detected in message text. Please enter a valid http:// or https:// URL.",
      };
    }
  }

  return { valid: true };
}

export function extractSafeFirstHttpUrl(text) {
  if (!text || typeof text !== "string") return null;
  const matches = text.match(CANDIDATE_URL_REGEX) || [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[),.!?]+$/, "");
    if (/^(https?:\/\/|www\.)/i.test(cleaned) && isSafeHttpUrl(cleaned)) {
      return /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    }
  }
  return null;
}
