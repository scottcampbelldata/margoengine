// The Python a test or check starts. On Windows `python3` is an app execution alias, and a spawn of one failed with EINVAL
// about once in thousands of runs under load, so the interpreter the Python install manager put in place is taken first and
// the alias is never started.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Its path or command, undefined on a machine with none. Anything but "not found" from a probe is thrown: a check must
 * not pass by skipping its script. With `modules`, the first candidate that imports every one of them (a test that
 * needs numpy, which the installed interpreter may lack while another on the path has it); undefined when none does.
 */
export function findPython({ run = spawnSync, platform = process.platform, env = process.env, modules = [] } = {}) {
  const installs = platform === 'win32' && env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Python') : '',
    installed =
      installs && existsSync(installs)
        ? readdirSync(installs)
            .filter((name) => name.startsWith('pythoncore-'))
            .map((name) => join(installs, name, 'python.exe'))
            .filter(existsSync)
        : [];
  for (const name of modules)
    if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(name)) throw new TypeError(`findPython: not a module name: ${name}`);
  const probe = (command) => {
    const { error, status } = run(
      command,
      modules.length ? ['-I', '-c', `import ${modules.join(', ')}`] : ['--version'],
    );
    if (error && error.code !== 'ENOENT') throw error;
    return status === 0;
  };
  if (!modules.length && installed.length) return installed[0];
  // On Windows `python3` is the app execution alias (see above), so `python` is asked first there.
  return [...installed, ...(platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'])].find(probe);
}
