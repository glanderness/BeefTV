// Shared SSRF and redirect guard for agent-host outbound HTTP requests
// (model provider fetch proxy and external Streamable HTTP MCP servers).
// When BEEFTV_HOSTED_MODE=1 or CANVAS_ALLOW_PRIVATE_UPSTREAMS=false, private,
// loopback, link-local, cloud-metadata, CGNAT, and reserved IPs are rejected
// both as literals and after DNS resolution, and HTTP redirects are disallowed.
import dns from 'node:dns/promises';
import net from 'node:net';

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

// Handles IPv4 literals as well as IPv4-mapped IPv6 in both dotted-quad
// (::ffff:169.254.169.254) and Node URL-canonicalized hex (::ffff:a9fe:a9fe,
// 0:0:0:0:0:ffff:a9fe:a9fe) forms.
export function extractIPv4Parts(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  const direct = ipv4Parts(ip);
  if (direct) return direct;
  const mappedPrefix = /^(?:::ffff:|(?:0{1,4}:){5}ffff:)(.+)$/i.exec(ip);
  if (!mappedPrefix) return null;
  const tail = mappedPrefix[1];
  const tailV4 = ipv4Parts(tail);
  if (tailV4) return tailV4;
  const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
  if (!hexPair) return null;
  const hi = parseInt(hexPair[1], 16);
  const lo = parseInt(hexPair[2], 16);
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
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
  if (ip === '::1' || /^(?:0{1,4}:){7}0{0,3}1$/.test(ip)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true;
  if (/^0*100:(?:0{1,4}:){3}/i.test(ip) || /^100::/i.test(ip)) return true;
  if (/^2001:0*db8:/i.test(ip)) return true;
  return false;
}

export async function assertSafeEgressUrl(rawUrl, { env = process.env, lookup = dns.lookup, label = '外部服务' } = {}) {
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
    ? [{ address: hostname }]
    : await lookup(hostname, { all: true });
  const ips = Array.isArray(resolved) ? resolved.map((entry) => (typeof entry === 'string' ? entry : entry?.address)).filter(Boolean) : [];
  if (ips.length === 0) {
    throw new Error(`无法解析${label}域名`);
  }
  for (const ip of ips) {
    if (isBlockedLinkLocalOrSpecialIP(ip)) {
      throw new Error('不允许访问链路本地、未指定或组播地址');
    }
    if (!allowPrivate && isPrivateOrLoopbackIP(ip)) {
      throw new Error(`当前环境禁止访问本机或内网${label}地址`);
    }
  }
  return parsed;
}

export function createSafeEgressFetch(baseFetch = globalThis.fetch, opts = {}) {
  return async (input, init = {}) => {
    const targetUrl = typeof input === 'string' || input instanceof URL ? String(input) : String(input?.url || '');
    await assertSafeEgressUrl(targetUrl, opts);
    return baseFetch(input, { ...init, redirect: 'error' });
  };
}
