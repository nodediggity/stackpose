/** Where a command reads and writes: the tests pass their own. */
export type Io = {
  readonly cwd: string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
};

/** Exit codes: the config is valid or built; it has problems; the command couldn't run. */
export const exit = { ok: 0, problems: 1, failed: 2 } as const;
