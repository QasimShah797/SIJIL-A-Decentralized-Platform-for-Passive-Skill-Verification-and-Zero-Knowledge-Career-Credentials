import { existsSync } from "node:fs";
import { platform } from "node:os";

/**
 * Fabric test-network identities often live under the WSL home directory.
 * Windows Node cannot open `/home/...` directly; map to the WSL UNC path.
 * Never logs path contents beyond existence checks by callers.
 */
export function resolveFabricFsPath(rawPath: string, hostPlatform: NodeJS.Platform = platform()): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return trimmed;
  if (hostPlatform !== "win32") return trimmed;

  // Already a WSL UNC path.
  if (/^\\\\wsl(?:\.localhost)?\\/i.test(trimmed)) return trimmed;

  // Linux absolute path written into a Windows .env (common local setup).
  if (trimmed.startsWith("/home/") || trimmed.startsWith("/mnt/")) {
    const normalized = trimmed.replace(/\//g, "\\");
    return `\\\\wsl$\\Ubuntu${normalized}`;
  }

  // Accidental `C:\home\...` mangling of a Linux path.
  const mangled = trimmed.match(/^[A-Za-z]:\\home\\(.*)$/i);
  if (mangled) {
    return `\\\\wsl$\\Ubuntu\\home\\${mangled[1]}`;
  }

  return trimmed;
}

export function fabricIdentityFilesExist(paths: {
  certPath: string;
  keyPath: string;
  tlsCertPath: string;
}): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const [label, value] of [
    ["cert", paths.certPath],
    ["key", paths.keyPath],
    ["tls", paths.tlsCertPath],
  ] as const) {
    const resolved = resolveFabricFsPath(value);
    if (!resolved || !existsSync(resolved)) missing.push(label);
  }
  return { ok: missing.length === 0, missing };
}
