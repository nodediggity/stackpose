import { parseArguments } from './arguments.ts';
import { buildFile, validateFile } from './config-file.ts';
import { dev, nodeSystem, type System } from './dev.ts';
import { init } from './init.ts';
import { exit, type Io } from './io.ts';
import { version } from './version.ts';

export { exit, type Io } from './io.ts';

export const help = `stackpose - a config-driven backend for frontends, at the edge

Usage:
  stackpose init [folder]                 Make a starter project (never overwrites a file)
  stackpose validate [file]               Check a config (default: stackpose.yaml)
  stackpose build [file] [--out <path>] [--openapi <path> [--app-version <v>]]
                                          Check a config and write it as JSON for the Worker
                                          (default: .stackpose/config.json beside the config),
                                          and the OpenAPI document, for one app version if given
  stackpose dev [file] [-- <wrangler args>]
                                          Build, run wrangler dev, and rebuild on each save
  stackpose help                          Show this help
  stackpose --version                     Show the version

Exit codes: 0 valid or built, 1 the config has problems, 2 the command couldn't run.
`;

export async function main(args: readonly string[], io: Io, system: System = nodeSystem): Promise<number> {
  const command = parseArguments(args);
  switch (command.kind) {
    case 'help':
      io.stdout(help);
      return exit.ok;
    case 'version':
      io.stdout(`stackpose ${version}\n`);
      return exit.ok;
    case 'wrong':
      io.stderr(`✗ ${command.message}\n\n${help}`);
      return exit.failed;
  }
  if (command.kind === 'init') return init(command.dir, io);
  if (command.kind === 'build') return buildFile(command, io);
  if (command.kind === 'dev') return dev(command.file, command.wrangler, io, system);
  return validateFile(command.file, io);
}
