/**
 * Utility for determining if a request is "trusted" for sensitive operations
 * like token injection or bypassing security gates.
 */

import { config } from './config.js';
import { resolveForwardedClientIp } from './forwarded-ip.js';

/** Regular expression to match IPv4 and IPv6 loopback addresses */
export const LOOPBACK_RE = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;

/**
 * Resolve the real client IP, accounting for local reverse proxies (X-Forwarded-For).
 * Only trusts forwarded headers if the direct connection is from a loopback address,
 * and treats loopback hops in the header as trusted proxies (see forwarded-ip.ts).
 */
export function getRealClientIp(req: { 
  socket: { remoteAddress?: string }; 
  headers: Record<string, string | string[] | undefined>;
}): string {
  const directIp = req.socket.remoteAddress || '';
  const isDirectLoopback = LOOPBACK_RE.test(directIp);
  
  if (isDirectLoopback) {
    const headersIp = resolveForwardedClientIp(
      req.headers['x-forwarded-for'],
      req.headers['x-real-ip'],
      (ip) => LOOPBACK_RE.test(ip),
    );
    if (headersIp) return headersIp;
  }
  
  return directIp;
}

/**
 * Determine if a request is trusted for server-side token injection.
 * 
 * NOTE: When config.auth is enabled, this function assumes the caller has
 * independently verified the session (as the WebSocket upgrade handler does).
 * In unauthenticated contexts like connect-defaults, it reflects the server's
 * CAPABILITY to inject tokens once trust is established.
 * 
 * A request is trusted if:
 * 1. Global auth is enabled (requires independent session verification for injection).
 * 2. OR the resolved client IP is a local loopback (local development).
 */
export function isRequestTrusted(req: { 
  socket: { remoteAddress?: string }; 
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  const clientIp = getRealClientIp(req);
  return config.auth || LOOPBACK_RE.test(clientIp) || isTrustedTailscaleUser(req);
}

/** Tailscale CGNAT IPv4 range (100.64.0.0/10) and the tailnet IPv6 prefix (fd7a:115c:a1e0::/48). */
const TAILNET_IP_RE = /^(?:::ffff:)?100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$|^fd7a:115c:a1e0:/i;

function trustedTailscaleLogins(): Set<string> {
  return new Set(
    (process.env.NERVE_TRUSTED_TAILSCALE_USERS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Trust a tailnet user that Tailscale Serve identified, when that login is listed in
 * NERVE_TRUSTED_TAILSCALE_USERS (comma-separated, empty by default = off).
 *
 * Tailscale Serve proxies from loopback, sets `Tailscale-User-Login` for tailnet users and strips
 * any client-supplied `Tailscale-User-*` headers. So all three must hold: the socket is loopback
 * (only a local proxy can reach this path), the forwarded client address is a tailnet address,
 * and the login is allowlisted. Funnel (public) traffic carries no identity header.
 */
export function isTrustedTailscaleUser(req: {
  socket: { remoteAddress?: string };
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  const allow = trustedTailscaleLogins();
  if (!allow.size || !LOOPBACK_RE.test(req.socket.remoteAddress || '')) return false;
  const raw = req.headers['tailscale-user-login'];
  const login = (Array.isArray(raw) ? raw[0] : raw || '').trim().toLowerCase();
  if (!login || !allow.has(login)) return false;
  return TAILNET_IP_RE.test(getRealClientIp(req));
}

/**
 * Determine if the server is capable and willing to inject a gateway token for this request.
 */
export function canInjectGatewayToken(req: { 
  socket: { remoteAddress?: string }; 
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  return !!config.gatewayToken && isRequestTrusted(req);
}
