#!/usr/bin/env node
// Entry point for the installed package: GateLocal ships its TypeScript sources and has no
// build step, so this registers the tsx loader in-process and then runs the CLI.
import { register } from 'tsx/esm/api';

register();
await import('../src/cli.ts');
