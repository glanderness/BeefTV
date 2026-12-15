// Pure security, approval-policy, stdio environment, and SSRF helpers for external MCP servers.
import os from 'node:os';
import path from 'node:path';
import { assertSafeEgressUrl, createSafeEgressFetch } from './hosted-egress-guard.mjs';

const SAFE_STDIO_ENV_KEYS = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM',
  'TMPDIR', 'TEMP', 'TMP',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME',
  'SystemRoot', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'PROGRAMDATA',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
];

export const DEFAULT_BLOCKED_STDIO_ENV_PATTERN = /^BEEFTV_AGENT_/i;

export const MCP_APPROVAL_POLICIES = new Set(['ask_writes', 'ask_all', 'trust']);

export function normalizeMcpApprovalPolicy(policy) {
  const raw = String(policy || '').trim().toLowerCase();
  return MCP_APPROVAL_POLICIES.has(raw) ? raw : 'ask_writes';
}

export function normalizeReadOnlyTools(readOnlyTools) {
  if (!Array.isArray(readOnlyTools)) return [];
  const seen = new Set();
  for (const raw of readOnlyTools) {
    const name = String(raw || '').trim();
    if (name) seen.add(name);
  }
  return [...seen].sort();
}

export function mcpToolRequiresApproval(toolName, toolAnnotations, approvalPolicy, readOnlyTools = []) {
  const policy = normalizeMcpApprovalPolicy(approvalPolicy);
  if (policy === 'trust') return false;
  if (policy === 'ask_all') return true;
  // Default 'ask_writes': fail-closed unless the owner explicitly allowlisted exact toolName
  // in readOnlyTools AND the server did not flag destructiveHint === true.
  // Untrusted server-supplied annotations.readOnlyHint alone NEVER bypasses approval.
  const name = String(toolName || '').trim();
  if (!name || toolAnnotations?.destructiveHint === true) return true;
  const allowlist = readOnlyTools instanceof Set ? readOnlyTools : new Set(normalizeReadOnlyTools(readOnlyTools));
  return !allowlist.has(name);
}

function appendFallbackDirsToPath(currentPath, dirs, platform = process.platform) {
  const isWin = platform === 'win32';
  const delim = isWin ? ';' : ':';
  const existing = typeof currentPath === 'string' ? currentPath : '';
  const parts = existing ? existing.split(delim).filter(Boolean) : [];
  const normalizeDir = (dir) => {
    const cleaned = String(dir || '').trim().replace(/[\\/]+$/, '');
    return isWin ? cleaned.toLowerCase() : cleaned;
  };
  const seen = new Set(parts.map(normalizeDir).filter(Boolean));
  const nextParts = [...parts];
  for (const rawDir of dirs) {
    const dir = String(rawDir || '').trim();
    const norm = normalizeDir(dir);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    nextParts.push(dir);
  }
  return nextParts.join(delim);
}

export function buildSafeStdioEnv(userEnv = {}, baseEnv = process.env, {
  blockedEnvPattern = DEFAULT_BLOCKED_STDIO_ENV_PATTERN,
  execPath = process.execPath,
  platform = process.platform,
  homeDir = os.homedir(),
} = {}) {
  const env = {};
  for (const key of SAFE_STDIO_ENV_KEYS) {
    if (typeof baseEnv[key] === 'string' && baseEnv[key].length > 0) {
      env[key] = baseEnv[key];
    }
  }
  for (const [k, v] of Object.entries(userEnv || {})) {
    const key = String(k || '').trim();
    if (!key || (blockedEnvPattern && blockedEnvPattern.test(key))) continue;
    env[key] = String(v ?? '');
  }
  const isWin = platform === 'win32';
  const pathMod = isWin ? path.win32 : path.posix;
  const execDir = execPath ? pathMod.dirname(String(execPath)) : '';
  const fallbackDirs = [];
  if (execDir && execDir !== '.') fallbackDirs.push(execDir);
  if (isWin) {
    const profileDir = env.USERPROFILE || baseEnv.USERPROFILE || homeDir;
    if (profileDir) fallbackDirs.push(path.win32.join(profileDir, '.local', 'bin'));
    const localAppData = env.LOCALAPPDATA || baseEnv.LOCALAPPDATA;
    if (localAppData) fallbackDirs.push(path.win32.join(localAppData, 'Programs', 'uv'));
  } else {
    const resolvedHome = env.HOME || baseEnv.HOME || homeDir;
    if (resolvedHome) fallbackDirs.push(path.posix.join(resolvedHome, '.local', 'bin'));
    fallbackDirs.push('/opt/homebrew/bin', '/usr/local/bin');
  }
  const nextPath = appendFallbackDirsToPath(env.PATH, fallbackDirs, platform);
  if (nextPath) {
    env.PATH = nextPath;
  }
  return env;
}

export async function assertSafeMcpHttpUrl(rawUrl, options = {}) {
  return assertSafeEgressUrl(rawUrl, { ...options, label: 'MCP ' });
}

export function createSafeMcpFetch(baseFetch = globalThis.fetch, options = {}) {
  return createSafeEgressFetch(baseFetch, { ...options, label: 'MCP ' });
}
