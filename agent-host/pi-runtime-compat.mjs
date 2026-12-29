import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PI_RUNTIME_PACKAGES = [
  '@earendil-works/pi-durable',
  '@earendil-works/pi-coding-agent',
  '@earendil-works/pi-ai',
  '@earendil-works/chord',
];

const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+$/;
const BASE_DIR = path.dirname(fileURLToPath(import.meta.url));

function findInstalledPackageJson(pkg, startDir = BASE_DIR) {
  let dir = path.resolve(startDir);
  for (;;) {
    const candidate = path.join(dir, 'node_modules', ...pkg.split('/'), 'package.json');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`${pkg}/package.json not found from ${startDir}`);
}

function readJsonVersion(filePath) {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return typeof parsed?.version === 'string' ? parsed.version.trim() : '';
}

export function assertPiRuntimeCompatibility({
  packageJsonPath = path.join(BASE_DIR, 'package.json'),
  resolvePackageJsonPath = (pkg) => findInstalledPackageJson(pkg, path.dirname(path.resolve(String(packageJsonPath)))),
} = {}) {
  const pkgManifest = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const deps = pkgManifest?.dependencies && typeof pkgManifest.dependencies === 'object'
    ? pkgManifest.dependencies
    : {};

  const mismatches = [];
  for (const pkg of PI_RUNTIME_PACKAGES) {
    const expected = typeof deps[pkg] === 'string' ? deps[pkg].trim() : '';
    if (!EXACT_SEMVER_RE.test(expected)) continue;
    let installed = '';
    try {
      const resolvedPath = resolvePackageJsonPath(pkg);
      installed = readJsonVersion(resolvedPath);
    } catch (error) {
      mismatches.push(`${pkg}: expected ${expected}, installed <missing: ${error?.message || 'not found'}>`);
      continue;
    }
    if (installed !== expected) {
      mismatches.push(`${pkg}: expected ${expected}, installed ${installed || '<unknown>'}`);
    }
  }

  if (mismatches.length > 0) {
    const error = new Error(
      `Pi runtime dependency version mismatch:\n- ${mismatches.join('\n- ')}\nRun "cd agent-host && bun install --frozen-lockfile" to sync node_modules.`,
    );
    error.code = 'PI_RUNTIME_VERSION_MISMATCH';
    error.mismatches = mismatches;
    throw error;
  }

  return { ok: true };
}
