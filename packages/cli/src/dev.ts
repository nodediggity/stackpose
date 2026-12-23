import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { access } from 'node:fs/promises';
import { constants } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { buildFile } from './config-file.ts';
import { exit, type Io } from './io.ts';

/** What `dev` needs from the machine: the tests pass their own. */
export type System = {
  /** The project's own `wrangler`, from `node_modules/.bin` in `folder` or above. */
  readonly findWrangler: (folder: string) => Promise<string | undefined>;
  readonly start: (command: string, args: readonly string[], cwd: string) => { readonly exited: Promise<number> };
  /** Calls `onChange` when `file` is saved; returns a function that stops watching. */
  readonly watch: (file: string, onChange: () => Promise<void>) => () => void;
};

/**
 * Builds the config, runs the project's `wrangler dev` beside it, and rebuilds
 * whenever the config is saved; Wrangler reloads the Worker when the JSON
 * changes. A save with problems leaves the last good build in place.
 */
export async function dev(file: string, args: readonly string[], io: Io, system: System): Promise<number> {
  const built = await buildFile(file, undefined, io);
  if (built !== exit.ok) return built;
  const project = dirname(resolve(io.cwd, file));
  const wrangler = await system.findWrangler(project);
  if (wrangler === undefined) {
    io.stderr("✗ wrangler isn't installed for this project: run npm install\n");
    return exit.failed;
  }

  // One rebuild at a time, in the order the saves came.
  let rebuilds = Promise.resolve();
  const unwatch = system.watch(resolve(io.cwd, file), () => {
    rebuilds = rebuilds.then(async () => {
      if ((await buildFile(file, undefined, io)) !== exit.ok) io.stderr('the last good build is still being served\n');
    });
    return rebuilds;
  });
  try {
    return await system.start(wrangler, ['dev', ...args], project).exited;
  } finally {
    unwatch();
  }
}

export const nodeSystem: System = {
  async findWrangler(folder) {
    for (let at = folder; ; at = dirname(at)) {
      const wrangler = join(at, 'node_modules', '.bin', 'wrangler');
      if (await access(wrangler).then(() => true, () => false)) return wrangler;
      if (dirname(at) === at) return undefined;
    }
  },

  start(command, args, cwd) {
    const child = spawn(command, args, { cwd, stdio: 'inherit' });
    // Ctrl-C reaches Wrangler too, from the terminal: wait for it to stop, and give its exit code.
    const ignore = () => {};
    process.on('SIGINT', ignore);
    const exited = new Promise<number>((done) => {
      child.on('error', () => done(exit.failed));
      child.on('exit', (code, signal) => done(code ?? 128 + (signal === null ? 0 : constants.signals[signal])));
    }).finally(() => process.off('SIGINT', ignore));
    return { exited };
  },

  watch: watchWith({
    folder: (folder, onEvent) => {
      const watcher = watch(folder, (_, name) => onEvent(name));
      return () => watcher.close();
    },
    later: (run) => {
      const timer = setTimeout(run, 50);
      return () => clearTimeout(timer);
    },
  }),
};

type Watching = {
  /** Calls `onEvent` with the name of each file that changes in `folder`. */
  readonly folder: (folder: string, onEvent: (name: string | null) => void) => () => void;
  /** Runs `run` a little later, unless cancelled first. */
  readonly later: (run: () => void) => () => void;
};

/**
 * Watches the config's folder, not the file: many editors save by replacing
 * the file, which would end a watch on the file itself. A burst of events
 * from one save gives one call.
 */
export function watchWith(watching: Watching): System['watch'] {
  return (file, onChange) => {
    let cancel = () => {};
    const stop = watching.folder(dirname(file), (name) => {
      if (name !== basename(file)) return;
      cancel();
      cancel = watching.later(() => {
        cancel = () => {};
        void onChange();
      });
    });
    return () => {
      cancel();
      stop();
    };
  };
}
