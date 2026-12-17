import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const HAIL_COMMAND_PATTERN = /\bhail(?:\.mjs)?\s+(?:hook|rewake|register|reg|unregister|unreg|drain)\b/;

/**
 * Match any hail-managed hook command, including the legacy pre-`hail hook`
 * snippets (`hail register …`, `hail drain …`, `hail unregister`) so upgrades
 * replace them instead of leaving two competing hooks installed.
 */
export function isHailHookCommand(command) {
  return typeof command === "string" && (command.includes("hail hook") || HAIL_COMMAND_PATTERN.test(command));
}

function groupHasHailHook(group, commandMatcher) {
  return Boolean(
    group?.hooks?.some?.((hook) => {
      const cmd = hook?.command;
      if (typeof cmd !== "string") return false;
      return typeof commandMatcher === "function" ? commandMatcher(cmd) : isHailHookCommand(cmd);
    })
  );
}

function stripHailHooks(group, commandMatcher) {
  if (!group || !Array.isArray(group.hooks)) return group;
  const kept = group.hooks.filter((hook) => {
    const cmd = hook?.command;
    if (typeof cmd !== "string") return true;
    return !(typeof commandMatcher === "function" ? commandMatcher(cmd) : isHailHookCommand(cmd));
  });
  if (kept.length === group.hooks.length) return group;
  return kept.length > 0 ? { ...group, hooks: kept } : null;
}

/**
 * Atomically write JSON config with an optional backup of the existing file.
 */
function writeJsonWithBackup(filePath, config, exists) {
  const suffix = randomUUID();
  const backup = exists ? `${filePath}.hail-backup-${suffix}` : "";
  const temporary = `${filePath}.hail-tmp-${suffix}`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (backup) fs.copyFileSync(filePath, backup, fs.constants.COPYFILE_EXCL);
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, {
      flag: "wx",
      mode: exists ? fs.statSync(filePath).mode & 0o777 : 0o600,
    });
    fs.renameSync(temporary, filePath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return backup;
}

function readJsonObject(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, config: {} };
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").trim();
  const config = raw ? JSON.parse(raw) : {};
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error(`Expected a JSON object in ${filePath}`);
  }
  return { exists: true, config };
}

/**
 * Merge hail hook groups into a JSON settings/hooks file without clobbering existing hooks.
 */
export function mergeJsonHooks(filePath, snippet, { dryRun = false, commandMatcher } = {}) {
  const { exists, config } = readJsonObject(filePath);
  config.hooks ??= {};
  if (typeof config.hooks !== "object" || Array.isArray(config.hooks)) {
    throw new Error(`Expected a hooks object in ${filePath}`);
  }

  const added = [];
  for (const [event, groups] of Object.entries(snippet)) {
    const current = config.hooks[event] ?? [];
    if (!Array.isArray(current)) {
      throw new Error(`Expected a hooks array for ${event} in ${filePath}`);
    }
    const targetCommands = new Set(
      groups.flatMap((group) =>
        Array.isArray(group?.hooks) ? group.hooks.map((hook) => hook?.command).filter(Boolean) : []
      )
    );
    const matcher = commandMatcher;
    const hasExact = groups.every((targetGroup) =>
      current.some((group) =>
        group?.matcher === targetGroup.matcher &&
        targetGroup.hooks?.every((targetHook) => group?.hooks?.some?.((hook) => isDeepStrictEqual(hook, targetHook)))
      )
    );
    const hasOtherHail = current.some((group) =>
      group?.hooks?.some?.((hook) => {
        const cmd = hook?.command;
        if (targetCommands.has(cmd)) return false;
        return typeof matcher === "function" ? matcher(cmd) : isHailHookCommand(cmd);
      })
    );
    // Already installed and no legacy/no-op variants: leave the event untouched.
    if (hasExact && !hasOtherHail) {
      config.hooks[event] = current;
      continue;
    }
    // Replace every hail-owned hook (legacy snippets included) with the current form.
    const cleaned = current
      .map((group) => stripHailHooks(group, matcher))
      .filter(Boolean);
    config.hooks[event] = [...cleaned, ...groups];
    added.push(event);
  }

  if (added.length === 0 || dryRun) {
    return { added, backup: "", dryRun };
  }

  const backup = writeJsonWithBackup(filePath, config, exists);
  return { added, backup, dryRun: false };
}

/**
 * Remove hail hook groups from a JSON settings/hooks file while preserving unrelated hooks.
 */
export function removeJsonHooks(filePath, { dryRun = false, commandMatcher } = {}) {
  if (!fs.existsSync(filePath)) {
    return { removed: [], backup: "", dryRun };
  }
  const { exists, config } = readJsonObject(filePath);
  if (!config.hooks || typeof config.hooks !== "object" || Array.isArray(config.hooks)) {
    return { removed: [], backup: "", dryRun };
  }

  const removed = [];
  for (const [event, groups] of Object.entries(config.hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups.filter((group) => !groupHasHailHook(group, commandMatcher));
    if (kept.length !== groups.length) {
      removed.push(event);
      if (kept.length > 0) {
        config.hooks[event] = kept;
      } else {
        delete config.hooks[event];
      }
    }
  }

  if (removed.length === 0 || dryRun) {
    return { removed, backup: "", dryRun };
  }

  const backup = writeJsonWithBackup(filePath, config, exists);
  return { removed, backup, dryRun: false };
}

/**
 * Merge a top-level named hook entry (Antigravity `~/.gemini/config/hooks.json` format)
 * without touching any other named hooks.
 */
export function mergeNamedJsonHook(filePath, hookName, spec, { dryRun = false } = {}) {
  const { exists, config } = readJsonObject(filePath);
  if (isDeepStrictEqual(config[hookName], spec)) {
    return { added: [], backup: "", dryRun };
  }
  const added = Object.keys(spec);
  if (dryRun) {
    return { added, backup: "", dryRun: true };
  }
  config[hookName] = spec;
  const backup = writeJsonWithBackup(filePath, config, exists);
  return { added, backup, dryRun: false };
}

/**
 * Remove a top-level named hook entry from a JSON hooks file while preserving unrelated hooks.
 */
export function removeNamedJsonHook(filePath, hookName, { dryRun = false } = {}) {
  if (!fs.existsSync(filePath)) {
    return { removed: [], backup: "", dryRun };
  }
  const { exists, config } = readJsonObject(filePath);
  if (!(hookName in config)) {
    return { removed: [], backup: "", dryRun };
  }
  const entry = config[hookName];
  const removed = entry && typeof entry === "object" && !Array.isArray(entry) ? Object.keys(entry) : [hookName];
  if (dryRun) {
    return { removed, backup: "", dryRun: true };
  }
  delete config[hookName];
  const backup = writeJsonWithBackup(filePath, config, exists);
  return { removed, backup, dryRun: false };
}

/**
 * Remove a file (and its parent directory if empty) unless dryRun is true.
 */
export function removeSkillFile(filePath, { dryRun = false, removeEmptyParent = true } = {}) {
  const exists = fs.existsSync(filePath);
  if (!exists || dryRun) return exists;
  fs.rmSync(filePath, { force: true });
  if (removeEmptyParent) {
    try {
      const parent = path.dirname(filePath);
      if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) {
        fs.rmdirSync(parent);
      }
    } catch {
      // Ignore non-empty or permission-restricted parent directories
    }
  }
  return true;
}
