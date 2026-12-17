import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveHomeDir } from "../../store.mjs";

/**
 * 遠端機器設定（`~/.hail/machines.json`）。此檔只描述「有哪些 peer、用哪種 Transport」，
 * 實際撥號與 relay 由 `src/adapters/transport/` 的 Transport Adapter 負責。
 *
 * machine 形狀：
 *   - `via`：任何可執行命令（stdio NDJSON，例如 `fly ssh console -a app` 或本機 node 測試命令）
 *   - `ssh`：ssh 主機名稱，預設遠端命令 `hail connect`
 *   - `relay: true`：對方會主動以 `hail connect --subscribe <name>` 連回來，本地不撥號，
 *     訊息寫入本機佇列（`queued_at_relay`）等待 relay 推送。
 */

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

export function addMachine({ name, ssh, via, relay = false, transport, hub, mcp2cli, remoteCmd = "hail connect", explicitHome }) {
  if (!name) throw new Error("Machine name is required.");
  const requestedTransport = transport ? String(transport).trim() : "";
  const isMcp = requestedTransport === "mcp" || (Boolean(hub) && !ssh && !via && !relay);
  if (!ssh && !via && !relay && !isMcp) {
    throw new Error("Specify either --ssh <host>, --via <command>, --relay, or --transport mcp --hub <hub>.");
  }
  if (isMcp && !hub) {
    throw new Error("Specify --hub <hub> for the mcp transport.");
  }
  const effectiveTransport = requestedTransport || (relay ? "relay" : via ? "via" : "ssh");
  const machines = readMachines(explicitHome);
  machines[name] = {
    name,
    ssh: ssh || null,
    via: via || null,
    relay: Boolean(relay),
    transport: effectiveTransport,
    ...(hub ? { hub: String(hub) } : {}),
    ...(mcp2cli ? { mcp2cli: String(mcp2cli) } : {}),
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
 * 已知的 relay 型態 machine：不主動撥號，訊息先進本地佇列等對方 `connect --subscribe` 取走。
 */
export function isRelayMachine(machine) {
  if (!machine) return false;
  return machine.relay === true || machine.transport === "relay";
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
