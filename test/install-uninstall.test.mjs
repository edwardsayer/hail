import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/hail.mjs");
const REPO_ROOT = path.dirname(path.dirname(CLI_PATH));

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "hail-install-test-"));
}

function runCli(home, args) {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: path.join(home, ".codex"),
    },
    encoding: "utf8",
    windowsHide: true,
  });
}

test("CLI hail install & uninstall for pi supports --dry-run and full cleanup", () => {
  const home = makeTempHome();
  try {
    const extPath = path.join(home, ".pi", "agent", "extensions", "hail-bridge.ts");

    const dryInstall = JSON.parse(runCli(home, ["install", "pi", "--dry-run", "--json"]));
    assert.equal(dryInstall.id, "pi");
    assert.equal(dryInstall.installed, true);
    assert.equal(dryInstall.dryRun, true);
    assert.equal(dryInstall.path, extPath);
    assert.equal(fs.existsSync(extPath), false);

    const installed = JSON.parse(runCli(home, ["install", "pi", "--json"]));
    assert.equal(installed.installed, true);
    assert.equal(installed.dryRun, false);
    assert.equal(fs.existsSync(extPath), true);
    const content = fs.readFileSync(extPath, "utf8");
    assert.match(content, /hailBridge/);
    assert.match(content, /watch/);
    assert.match(content, /sessionManager\?\.getSessionId\?\.\(\)/);
    assert.match(content, /pi:sessionManager/);
    assert.match(content, /--timeout.*30000/);
    assert.match(content, /Array\.isArray\(messages\) && messages\.length > 0/);
    assert.match(content, /unregister\(sessionId, sessionIdSource\)/);

    const dryUninstall = JSON.parse(runCli(home, ["uninstall", "pi", "--dry-run", "--json"]));
    assert.equal(dryUninstall.uninstalled, true);
    assert.equal(dryUninstall.dryRun, true);
    assert.equal(fs.existsSync(extPath), true);

    const uninstalled = JSON.parse(runCli(home, ["uninstall", "pi", "--json"]));
    assert.equal(uninstalled.uninstalled, true);
    assert.equal(uninstalled.dryRun, false);
    assert.equal(fs.existsSync(extPath), false);

    const secondUninstall = JSON.parse(runCli(home, ["uninstall", "pi", "--json"]));
    assert.equal(secondUninstall.uninstalled, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("CLI hail install & uninstall for agy / antigravity supports --dry-run and alias", () => {
  const home = makeTempHome();
  try {
    const skillDir = path.join(home, ".agents", "skills", "hail");
    const skillPath = path.join(skillDir, "SKILL.md");
    const hooksPath = path.join(home, ".gemini", "config", "hooks.json");
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
    fs.writeFileSync(
      hooksPath,
      JSON.stringify({ herdr: { PreInvocation: [{ type: "command", command: "herdr-hook" }] } }, null, 2)
    );

    const dryInstall = JSON.parse(runCli(home, ["install", "agy", "--dry-run", "--json"]));
    assert.equal(dryInstall.id, "antigravity");
    assert.equal(dryInstall.installed, true);
    assert.equal(dryInstall.dryRun, true);
    assert.equal(dryInstall.path, skillPath);
    assert.deepEqual(dryInstall.hooks_added, ["SessionStart", "PreInvocation", "Stop"]);
    assert.equal(fs.existsSync(skillPath), false);

    const installed = JSON.parse(runCli(home, ["install", "agy", "--json"]));
    assert.equal(installed.id, "antigravity");
    assert.equal(installed.installed, true);
    assert.equal(fs.existsSync(skillPath), true);
    assert.match(fs.readFileSync(skillPath, "utf8"), /Antigravity Direct Delivery/);
    assert.deepEqual(installed.hooks_added, ["SessionStart", "PreInvocation", "Stop"]);

    const hooksAfterInstall = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    assert.deepEqual(hooksAfterInstall.herdr, { PreInvocation: [{ type: "command", command: "herdr-hook" }] });
    assert.equal(hooksAfterInstall.hail.SessionStart[0].command, "hail hook SessionStart --harness antigravity");
    assert.equal(hooksAfterInstall.hail.PreInvocation[0].command, "hail hook PreInvocation --harness antigravity");
    assert.equal(hooksAfterInstall.hail.Stop[0].command, "hail hook Stop --harness antigravity");

    // Idempotent second install does not duplicate or rewrite hooks
    const secondInstall = JSON.parse(runCli(home, ["install", "agy", "--json"]));
    assert.deepEqual(secondInstall.hooks_added, []);

    const dryUninstall = JSON.parse(runCli(home, ["uninstall", "antigravity", "--dry-run", "--json"]));
    assert.equal(dryUninstall.uninstalled, true);
    assert.equal(dryUninstall.dryRun, true);
    assert.equal(fs.existsSync(skillPath), true);
    assert.deepEqual(dryUninstall.hooks_removed, ["SessionStart", "PreInvocation", "Stop"]);

    const uninstalled = JSON.parse(runCli(home, ["uninstall", "agy", "--json"]));
    assert.equal(uninstalled.uninstalled, true);
    assert.equal(uninstalled.skill_removed, true);
    assert.deepEqual(uninstalled.hooks_removed, ["SessionStart", "PreInvocation", "Stop"]);
    assert.equal(fs.existsSync(skillPath), false);
    assert.equal(fs.existsSync(skillDir), false);
    const hooksAfterUninstall = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    assert.equal("hail" in hooksAfterUninstall, false);
    assert.deepEqual(hooksAfterUninstall.herdr, { PreInvocation: [{ type: "command", command: "herdr-hook" }] });

    const secondUninstall = JSON.parse(runCli(home, ["uninstall", "agy", "--json"]));
    assert.equal(secondUninstall.uninstalled, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("CLI hail install & uninstall for codex preserves existing hooks and supports --dry-run", () => {
  const home = makeTempHome();
  try {
    const codexDir = path.join(home, ".codex");
    const hooksPath = path.join(codexDir, "hooks.json");
    fs.mkdirSync(codexDir, { recursive: true });
    const existing = {
      customFlag: true,
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "existing-codex-hook" }] }],
      },
    };
    fs.writeFileSync(hooksPath, JSON.stringify(existing, null, 2));

    const dryInstall = JSON.parse(runCli(home, ["install", "codex", "--dry-run", "--json"]));
    assert.equal(dryInstall.id, "codex");
    assert.equal(dryInstall.dryRun, true);
    assert.deepEqual(dryInstall.hooks_added, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]);
    assert.equal(dryInstall.backup, "");
    assert.deepEqual(JSON.parse(fs.readFileSync(hooksPath, "utf8")), existing);

    const installed = JSON.parse(runCli(home, ["install", "codex", "--json"]));
    assert.equal(installed.installed, true);
    assert.equal(installed.dryRun, false);
    assert.deepEqual(installed.hooks_added, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]);
    assert.ok(installed.backup && fs.existsSync(installed.backup));

    const afterInstall = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    assert.equal(afterInstall.customFlag, true);
    assert.equal(afterInstall.hooks.SessionStart.length, 2);
    assert.equal(afterInstall.hooks.SessionStart[0].hooks[0].command, "existing-codex-hook");

    const dryUninstall = JSON.parse(runCli(home, ["uninstall", "codex", "--dry-run", "--json"]));
    assert.equal(dryUninstall.uninstalled, true);
    assert.equal(dryUninstall.dryRun, true);
    assert.deepEqual(dryUninstall.hooks_removed, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]);
    assert.equal(JSON.parse(fs.readFileSync(hooksPath, "utf8")).hooks.Stop.length, 1);

    const uninstalled = JSON.parse(runCli(home, ["uninstall", "codex", "--json"]));
    assert.equal(uninstalled.uninstalled, true);
    assert.equal(uninstalled.dryRun, false);
    assert.deepEqual(uninstalled.hooks_removed, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]);
    assert.ok(uninstalled.backup && fs.existsSync(uninstalled.backup));

    const afterUninstall = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    assert.equal(afterUninstall.customFlag, true);
    assert.deepEqual(afterUninstall.hooks.SessionStart, existing.hooks.SessionStart);
    assert.equal(afterUninstall.hooks.PostToolUse, undefined);
    assert.equal(afterUninstall.hooks.Stop, undefined);

    const secondUninstall = JSON.parse(runCli(home, ["uninstall", "codex", "--json"]));
    assert.equal(secondUninstall.uninstalled, false);
    assert.deepEqual(secondUninstall.hooks_removed, []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("CLI hail install & uninstall for claude / claude-code preserves existing settings and supports --dry-run", () => {
  const home = makeTempHome();
  try {
    const claudeDir = path.join(home, ".claude");
    const settingsPath = path.join(claudeDir, "settings.json");
    const skillDir = path.join(claudeDir, "skills", "hail");
    const skillPath = path.join(skillDir, "SKILL.md");
    fs.mkdirSync(claudeDir, { recursive: true });
    const existing = {
      theme: "dark",
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "existing-claude-hook" }] }],
      },
    };
    fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2));

    const dryInstall = JSON.parse(runCli(home, ["install", "claude", "--dry-run", "--json"]));
    assert.equal(dryInstall.id, "claude-code");
    assert.equal(dryInstall.dryRun, true);
    assert.deepEqual(dryInstall.hooks_added, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]);
    assert.equal(fs.existsSync(skillPath), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, "utf8")), existing);

    const installed = JSON.parse(runCli(home, ["install", "claude", "--json"]));
    assert.equal(installed.id, "claude-code");
    assert.equal(installed.installed, true);
    assert.equal(fs.existsSync(skillPath), true);
    assert.deepEqual(installed.hooks_added, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]);
    assert.ok(installed.backup && fs.existsSync(installed.backup));

    const afterInstall = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(afterInstall.theme, "dark");
    assert.equal(afterInstall.hooks.SessionStart.length, 2);
    assert.equal(afterInstall.hooks.Stop[0].hooks[0].command, "hail hook Stop --harness claude-code");

    const dryUninstall = JSON.parse(runCli(home, ["uninstall", "claude-code", "--dry-run", "--json"]));
    assert.equal(dryUninstall.uninstalled, true);
    assert.equal(dryUninstall.dryRun, true);
    assert.equal(dryUninstall.skill_removed, true);
    assert.deepEqual(dryUninstall.hooks_removed, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]);
    assert.equal(fs.existsSync(skillPath), true);

    const uninstalled = JSON.parse(runCli(home, ["uninstall", "claude", "--json"]));
    assert.equal(uninstalled.uninstalled, true);
    assert.equal(uninstalled.skill_removed, true);
    assert.deepEqual(uninstalled.hooks_removed, ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"]);
    assert.equal(fs.existsSync(skillPath), false);
    assert.equal(fs.existsSync(skillDir), false);

    const afterUninstall = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(afterUninstall.theme, "dark");
    assert.deepEqual(afterUninstall.hooks.SessionStart, existing.hooks.SessionStart);
    assert.equal(afterUninstall.hooks.PostToolUse, undefined);
    assert.equal(afterUninstall.hooks.Stop, undefined);
    assert.equal(afterUninstall.hooks.SessionEnd, undefined);

    const secondUninstall = JSON.parse(runCli(home, ["uninstall", "claude", "--json"]));
    assert.equal(secondUninstall.uninstalled, false);
    assert.deepEqual(secondUninstall.hooks_removed, []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("CLI hail install migrates legacy hail hooks and uninstall removes them", () => {
  const home = makeTempHome();
  try {
    const claudeDir = path.join(home, ".claude");
    const settingsPath = path.join(claudeDir, "settings.json");
    fs.mkdirSync(claudeDir, { recursive: true });
    const legacy = {
      hooks: {
        SessionStart: [
          { hooks: [{ type: "command", command: "existing-hook" }] },
          { hooks: [{ type: "command", command: "hail register --harness claude-code --status idle --interactive-only" }] },
        ],
        PostToolUse: [{ hooks: [{ type: "command", command: "hail drain --mark-read" }] }],
      },
    };
    fs.writeFileSync(settingsPath, JSON.stringify(legacy));

    const installed = JSON.parse(runCli(home, ["install", "claude", "--json"]));
    assert.ok(installed.hooks_added.includes("SessionStart"));
    assert.ok(installed.hooks_added.includes("PostToolUse"));

    const after = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const commands = Object.values(after.hooks).flat().flatMap((group) => group.hooks.map((h) => h.command));
    assert.ok(commands.includes("existing-hook"));
    assert.ok(commands.includes("hail hook SessionStart --harness claude-code"));
    assert.ok(commands.includes("hail hook PostToolUse --harness claude-code"));
    assert.ok(!commands.some((c) => c.startsWith("hail register")));
    assert.ok(!commands.some((c) => c.startsWith("hail drain")));

    const uninstalled = JSON.parse(runCli(home, ["uninstall", "claude", "--json"]));
    assert.equal(uninstalled.uninstalled, true);
    const finalConfig = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const finalCommands = Object.values(finalConfig.hooks ?? {})
      .flat()
      .flatMap((group) => group.hooks.map((h) => h.command));
    assert.deepEqual(finalCommands, ["existing-hook"]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("CLI hail install & uninstall for workspaces returns no-op contract", () => {
  const home = makeTempHome();
  try {
    const resInstall = JSON.parse(runCli(home, ["install", "herdr", "--json"]));
    assert.equal(resInstall.id, "herdr");
    assert.equal(resInstall.installed, false);

    const resUninstall = JSON.parse(runCli(home, ["uninstall", "herdr", "--json"]));
    assert.equal(resUninstall.id, "herdr");
    assert.equal(resUninstall.uninstalled, false);

    const resWs = JSON.parse(runCli(home, ["workspaces", "install", "acp-host", "--dry-run", "--json"]));
    assert.equal(resWs.id, "acp-host");
    assert.equal(resWs.installed, false);
    assert.equal(resWs.dryRun, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
