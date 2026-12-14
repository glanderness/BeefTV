// Shared SSRF and redirect guard for agent-host outbound HTTP requests
// (model provider fetch proxy and external Streamable HTTP MCP servers).
// When BEEFTV_HOSTED_MODE=1 or CANVAS_ALLOW_PRIVATE_UPSTREAMS=false, private,
// loopback, link-local, cloud-metadata, CGNAT, and reserved IPs are rejected
// both as literals and after DNS resolution, and HTTP redirects are disallowed.
import { AsyncLocalStorage } from 'node:async_hooks';
import dnsCb from 'node:dns';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

export function isHostedMode(env = process.env) {
  return String(env?.BEEFTV_HOSTED_MODE || '').trim() === '1';
}

export function allowPrivateUpstreams(env = process.env) {
  if (isHostedMode(env)) {
    return false;
  }
  const raw = String(env?.CANVAS_ALLOW_PRIVATE_UPSTREAMS || '').trim().toLowerCase();
  return !['0', 'false', 'no'].includes(raw);
}

export function isStrictEgressActive(env = process.env) {
  return !allowPrivateUpstreams(env);
}

export function isAllowedPrivateHost(host, env = process.env) {
  if (isHostedMode(env)) {
    return false;
  }
  const normalized = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (!normalized) return false;
  return String(env?.CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS || '')
    .split(',')
    .map((item) => item.trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean)
    .includes(normalized);
}

function ipv4Parts(ip) {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

// Parses compressed or full IPv6 into 8 16-bit numeric groups (supports embedded trailing IPv4).
function parseIPv6Groups(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  if (!ip.includes(':')) return null;

  const lastColon = ip.lastIndexOf(':');
  const tail = ip.slice(lastColon + 1);
  let tailGroups = null;
  if (tail.includes('.')) {
    const v4 = ipv4Parts(tail);
    if (!v4) return null;
    tailGroups = [((v4[0] << 8) | v4[1]), ((v4[2] << 8) | v4[3])];
    ip = ip.slice(0, lastColon);
    if (ip.endsWith(':')) ip += ':'; // preserve '::' after trimming dotted tail (e.g. ::127.0.0.1 -> ::, 64:ff9b::127.0.0.1 -> 64:ff9b::)
    if (ip === ':') ip = '::';
  }

  const dbl = ip.split('::');
  if (dbl.length > 2) return null;
  const parseSide = (side) => (side ? side.split(':').map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : -1)) : []);
  const head = parseSide(dbl[0]);
  const right = dbl.length === 2 ? parseSide(dbl[1]) : [];
  if (head.some((n) => n < 0) || right.some((n) => n < 0)) return null;

  const extra = tailGroups ? tailGroups.length : 0;
  const totalFixed = head.length + right.length + extra;
  if (dbl.length === 1) {
    if (totalFixed !== 8) return null;
    return [...head, ...(tailGroups || [])];
  }
  if (totalFixed > 8) return null;
  const zeros = new Array(8 - totalFixed).fill(0);
  return [...head, ...zeros, ...right, ...(tailGroups || [])];
}

// Handles IPv4 literals as well as IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96),
// NAT64 (64:ff9b::/96, 64:ff9b:1::/48), and 6to4 (2002::/16) in dotted-quad or hex forms.
export function extractIPv4Parts(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  const direct = ipv4Parts(ip);
  if (direct) return direct;
  const groups = parseIPv6Groups(ip);
  if (!groups) return null;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const trailingV4 = [(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff];
  // IPv4-mapped (::ffff:0:0/96)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return trailingV4;
  }
  // IPv4-translated (::ffff:0:0:0/96 -> ::ffff:0:a.b.c.d)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return trailingV4;
  }
  // IPv4-compatible (::/96, excluding :: and ::1)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && !(g6 === 0 && g7 <= 1)) {
    return trailingV4;
  }
  // NAT64 well-known & local-use (64:ff9b::/96 and 64:ff9b:1::/48)
  if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 0x0001)) {
    return trailingV4;
  }
  // 6to4 (2002::/16)
  if (g0 === 0x2002) {
    return [(g1 >> 8) & 0xff, g1 & 0xff, (g2 >> 8) & 0xff, g2 & 0xff];
  }
  return null;
}

export function isBlockedLinkLocalOrSpecialIP(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  const v4 = extractIPv4Parts(ip);
  if (v4) {
    const [a, b] = v4;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ip === '::' || /^(?:0{1,4}:){7}0{1,4}$/.test(ip)) return true;
  if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
  if (ip.startsWith('ff')) return true;
  return false;
}

export function isPrivateOrLoopbackIP(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  const v4 = extractIPv4Parts(ip);
  if (v4) {
    const [a, b, c] = v4;
    if (a === 127) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    return false;
  }
  const groups = parseIPv6Groups(ip);
  if (groups) {
    // ::1 loopback
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;
    // fc00::/7 ULA
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    // 100::/64 discard-only
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true;
    // 2001:db8::/32 documentation
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;
    // 2001::/32 Teredo tunneling
    if (groups[0] === 0x2001 && groups[1] === 0x0000) return true;
  }
  return false;
}

const pinnedLookupContext = new AsyncLocalStorage();
const pinnedEgressDispatcher = typeof Agent === 'function'
  ? new Agent({
      connect: {
        lookup(hostname, options, callback) {
          const pinned = pinnedLookupContext.getStore();
          const normalized = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
          if (pinned && pinned.hostname === normalized && pinned.addresses.length > 0) {
            if (options?.all) {
              callback(null, pinned.addresses);
              return;
            }
            const first = pinned.addresses[0];
            callback(null, first.address, first.family);
            return;
          }
          dnsCb.lookup(hostname, options, callback);
        },
      },
    })
  : null;

export async function resolveSafeEgressTarget(rawUrl, { env = process.env, lookup = dns.lookup, label = '外部服务' } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error(`${label}地址无效`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label}地址只支持 http/https`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label}地址不允许内嵌认证信息`);
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!hostname) {
    throw new Error(`${label}地址无效`);
  }
  const allowPrivate = allowPrivateUpstreams(env) || isAllowedPrivateHost(hostname, env);
  if (parsed.protocol === 'http:' && !allowPrivate) {
    throw new Error(`当前环境禁止访问非 HTTPS 外部${label}地址`);
  }
  if (!allowPrivate && (hostname === 'localhost' || hostname.endsWith('.localhost'))) {
    throw new Error(`当前环境禁止访问本机${label}地址`);
  }
  const ipKind = net.isIP(hostname);
  const resolved = ipKind > 0
    ? [{ address: hostname, family: ipKind }]
    : await lookup(hostname, { all: true });
  const addresses = (Array.isArray(resolved) ? resolved : [])
    .map((entry) => {
      const address = typeof entry === 'string' ? entry : entry?.address;
      if (!address) return null;
      const family = net.isIP(address) || (Number.isInteger(entry?.family) ? entry.family : 4);
      return { address, family };
    })
    .filter(Boolean);
  if (addresses.length === 0) {
    throw new Error(`无法解析${label}域名`);
  }
  for (const { address } of addresses) {
    if (isBlockedLinkLocalOrSpecialIP(address)) {
      throw new Error('不允许访问链路本地、未指定或组播地址');
    }
    if (!allowPrivate && isPrivateOrLoopbackIP(address)) {
      throw new Error(`当前环境禁止访问本机或内网${label}地址`);
    }
  }
  return { url: parsed, hostname, addresses, isIpLiteral: ipKind > 0 };
}

export async function assertSafeEgressUrl(rawUrl, opts = {}) {
  const { url } = await resolveSafeEgressTarget(rawUrl, opts);
  return url;
}

export function withPinnedEgressDispatch(target, baseFetch, input, init = {}) {
  const nextInit = { ...init, redirect: 'error' };
  const usePinned = baseFetch === globalThis.fetch && pinnedEgressDispatcher && typeof undiciFetch === 'function' && target && !target.isIpLiteral;
  if (!usePinned) return baseFetch(input, nextInit);
  return pinnedLookupContext.run(
    { hostname: target.hostname, addresses: target.addresses },
    () => undiciFetch(input, { ...nextInit, dispatcher: nextInit.dispatcher ?? pinnedEgressDispatcher }),
  );
}

export function createSafeEgressFetch(baseFetch = globalThis.fetch, opts = {}) {
  return async (input, init = {}) => {
    const targetUrl = typeof input === 'string' || input instanceof URL ? String(input) : String(input?.url || '');
    const target = await resolveSafeEgressTarget(targetUrl, opts);
    return withPinnedEgressDispatch(target, baseFetch, input, init);
  };
}
