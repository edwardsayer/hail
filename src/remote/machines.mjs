import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveHomeDir } from "../store.mjs";

/**
 * Split a command string into argv tokens without invoking a shell (supports single/double quotes).
 */
export function splitCommandArgs(cmdStr) {
  const args = [];
  let current = "";
  let quote = null;
  let escaped = false;

  for (let i = 0; i < cmdStr.length; i++) {
    const ch = cmdStr[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      // Keep Windows backslashes unless escaping quote
      const next = cmdStr[i + 1];
      if (next === '"' || next === "'") {
        escaped = true;
        continue;
      }
      current += ch;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) args.push(current);
  return args;
}

export function getMachinesPath(explicitHome) {
  return path.join(resolveHomeDir(explicitHome), "machines.json");
}

export function readMachines(explicitHome) {
  const filePath = getMachinesPath(explicitHome);
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) || {};
  } catch {
    return {};
  }
}

export function writeMachines(machines, explicitHome) {
  const homeDir = resolveHomeDir(explicitHome);
  fs.mkdirSync(homeDir, { recursive: true });
  const filePath = getMachinesPath(explicitHome);
  fs.writeFileSync(filePath, JSON.stringify(machines, null, 2), "utf8");
  return filePath;
}

export function addMachine({ name, ssh, via, remoteCmd = "hail connect", explicitHome }) {
  if (!name) throw new Error("Machine name is required.");
  if (!ssh && !via) throw new Error("Specify either --ssh <host> or --via <command>.");
  const machines = readMachines(explicitHome);
  machines[name] = {
    name,
    ssh: ssh || null,
    via: via || null,
    remoteCmd,
    status: "configured",
    updatedAt: Date.now(),
  };
  writeMachines(machines, explicitHome);
  return machines[name];
}

export function removeMachine(name, explicitHome) {
  const machines = readMachines(explicitHome);
  if (!machines[name]) return false;
  delete machines[name];
  writeMachines(machines, explicitHome);
  return true;
}

export function listMachines(explicitHome) {
  return Object.values(readMachines(explicitHome));
}

export function getMachine(name, explicitHome) {
  const machines = readMachines(explicitHome);
  return machines[name] || null;
}

export function getLocalMachineName(env = process.env) {
  return env.HAIL_MACHINE_NAME || os.hostname().toLowerCase();
}

/**
 * Build [executable, ...args] for spawning the remote `hail connect` stdio channel.
 */
export function buildTransportCommand(machine, extraConnectArgs = []) {
  if (machine.via) {
    const baseTokens = splitCommandArgs(machine.via);
    if (baseTokens.length === 0) throw new Error(`Invalid --via command for machine ${machine.name}`);
    return {
      command: baseTokens[0],
      args: [...baseTokens.slice(1), ...extraConnectArgs],
    };
  }
  if (machine.ssh) {
    const remoteTokens = splitCommandArgs(machine.remoteCmd || "hail connect");
    return {
      command: "ssh",
      args: ["-o", "BatchMode=yes", machine.ssh, ...remoteTokens, ...extraConnectArgs],
    };
  }
  throw new Error(`Machine ${machine.name} has neither ssh nor via configured.`);
}

export function parseRemoteTarget(target) {
  if (!target || typeof target !== "string") return null;
  const idx = target.indexOf("/");
  if (idx <= 0) return null;
  return {
    machine: target.slice(0, idx),
    target: target.slice(idx + 1),
  };
}
