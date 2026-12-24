// Where an Otari gateway lives and who runs it. Otari serves its API under
// /api/v1; some deployments put a proxy in front that rewrites /v1 to it.

export const LOCAL_OTARI_ADDRESS = 'http://localhost:8000';
/** Mozilla's hosted Otari, used when none runs on this computer. */
export const HOSTED_OTARI_ADDRESS = 'https://api.otari.ai';
/** Where accounts on Mozilla's EU servers sign in. Their keys work nowhere else. */
export const HOSTED_OTARI_EU_ADDRESS = 'https://eu.api.otari.ai';
export const DEFAULT_OTARI_CLIENT_ID = 'skink';

export type OtariApiPrefix = '/api/v1' | '/v1';
export const OTARI_API_PREFIXES: readonly OtariApiPrefix[] = ['/api/v1', '/v1'];

export type ParsedOtariAddress =
  | { ok: true; origin: string; prefix: OtariApiPrefix | null }
  | { ok: false; reason: 'invalid' | 'insecure' };

export interface OtariEndpoints {
  api: string;
  models: string;
  chatCompletions: string;
  authorize: string;
  token: string;
  revoke: string;
}

export type OtariOperator = { kind: 'local' } | { kind: 'remote'; host: string };

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostname);
}

function withScheme(input: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return input;
  const hostname = input.split(/[/:]/, 1)[0].toLowerCase();
  return `${isLoopbackHostname(hostname) ? 'http' : 'https'}://${input}`;
}

/**
 * Accepts an HTTPS address, or plain HTTP only on this machine, with no path
 * beyond an API prefix. Anything that isn't loopback travels to someone
 * else's server, so it must be encrypted.
 */
export function parseOtariAddress(input: string): ParsedOtariAddress {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: 'invalid' };

  let url: URL;
  try {
    url = new URL(withScheme(trimmed));
  } catch {
    return { ok: false, reason: 'invalid' };
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return { ok: false, reason: 'invalid' };
  if (url.username || url.password || url.search || url.hash || trimmed.includes('#')) {
    return { ok: false, reason: 'invalid' };
  }
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) {
    return { ok: false, reason: 'insecure' };
  }

  const path = url.pathname.replace(/\/+$/, '');
  if (path === '') return { ok: true, origin: url.origin, prefix: null };
  const prefix = OTARI_API_PREFIXES.find((candidate) => candidate === path);
  if (!prefix) return { ok: false, reason: 'invalid' };
  return { ok: true, origin: url.origin, prefix };
}

/**
 * Where requests to a saved API go. Otari's own API moved from otari.ai, which
 * now answers 404, to api.otari.ai. A sign-in saved for otari.ai keeps that
 * address, because its key, permissions and chats are all kept under it; only
 * its requests move. Every other server is used exactly as it was entered.
 * skink-agent does the same for chat (`gatewayRequestApi`).
 */
export function otariRequestApi(api: string): string {
  return api === 'https://otari.ai/api/v1' || api === 'https://otari.ai/v1'
    ? `${HOSTED_OTARI_ADDRESS}/api/v1`
    : api;
}

export function otariEndpoints(origin: string, prefix: OtariApiPrefix): OtariEndpoints {
  const api = `${origin}${prefix}`;
  const requests = otariRequestApi(api);
  return {
    api,
    models: `${requests}/models`,
    chatCompletions: `${requests}/chat/completions`,
    authorize: `${requests}/oauth/apps/authorize`,
    token: `${requests}/oauth/apps/token`,
    revoke: `${requests}/oauth/apps/revoke`,
  };
}

/**
 * Only a server on this machine is local. A remote Otari is run by whoever
 * operates its host, even when it serves open-weight models, so "local" is
 * never inferred from anything but the address (a model ID like
 * `ollama:...` says nothing about where it runs).
 */
export function otariOperator(origin: string): OtariOperator {
  const { hostname } = new URL(origin);
  return isLoopbackHostname(hostname) ? { kind: 'local' } : { kind: 'remote', host: hostname };
}

/** The name Skink saves an Otari provider under: a remote one is named for its host. */
export function otariProviderName(operator: OtariOperator): string {
  return operator.kind === 'local' ? 'Otari' : `Otari (${operator.host})`;
}
