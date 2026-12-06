// Copies a scene's assets from another machine's asset library into this one's (the folder the dev server serves at
// /asset-library/) over SSH: each named file or folder under each folder, when it exists there, so a page loads the
// Blender lanes' latest exports. A film names what it loads; this does the copying. The far side is a Windows host
// (PowerShell over OpenSSH, as the dev PC); `exec` is replaceable for a test.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Copies `files` (`{ '<folder>': ['<file or folder>', ...] }`, folders relative to the libraries' roots) from `host`'s
 * `remote` library to the `local` one; a name the host does not have is left out. Resolves the copied paths.
 * @param {{ host: string, remote: string, local: string, files: Record<string, string[]>, exec?: typeof execFileSync, log?: (line: string) => void }} options
 */
export function syncAssets({ host, remote, local, files, exec = execFileSync, log = console.log }) {
  if (!host || !remote || !local) throw new TypeError('syncAssets needs a host, the remote library and the local one');
  const far = remote.replaceAll('\\', '/'),
    copied = [];
  const exists = (path) => {
    try {
      exec('ssh', [host, `if (Test-Path '${path.replaceAll("'", "''")}') { exit 0 } else { exit 1 }`], {
        stdio: 'ignore',
        timeout: 60000,
      });
      return true;
    } catch (error) {
      if (error?.status === 1) return false;
      throw error;
    }
  };
  for (const [folder, names] of Object.entries(files)) {
    mkdirSync(join(local, folder), { recursive: true });
    for (const name of names) {
      const path = `${far}/${folder}/${name}`;
      if (!exists(path)) continue;
      exec('scp', ['-q', '-r', `${host}:${path}`, join(local, folder) + '/'], {
        stdio: 'inherit',
        timeout: 15 * 60 * 1000,
      });
      copied.push(`${folder}/${name}`);
      log(`${folder}/${name}`);
    }
  }
  return copied;
}
