// A module that took `spawn` and `execFile` of node:child_process by name when it was imported,
// before any test called trackChildren.
import { execFile, spawn } from 'node:child_process';

export const startWithSpawn = (args) => spawn(process.execPath, args);
export const startWithExecFile = (args) => execFile(process.execPath, args);
