import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openStore } from "../src/store.mjs";
import { createHarnessRegistry } from "../src/adapters/harness/registry.mjs";
import { addMachine } from "../src/remote/machines.mjs";
import { registerAgent } from "../src/router.mjs";

const CLI_PATH = path.resolve(import.meta.dirname, "../bin/hail.mjs");
const REPO_ROOT = path.dirname(path.dirname(CLI_PATH));

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDirs(dirs) {
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore temp cleanup lock on Windows
    }
  }
}

function runPeek(home, args, extraEnv = {}) {
  return execFileSync(process.execPath, [CLI_PATH, "peek", ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, HAIL_HOME: home, ...extraEnv },
    encoding: "utf8",
    windowsHide: true,
  });
}

function runCli(home, args, extraEnv = {}) {
  return execFileSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, HAIL_HOME: home, ...extraEnv },
    encoding: "utf8",
    windowsHide: true,
  });
}

function runCliExpectFail(home, args, extraEnv = {}) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, HAIL_HOME: home, ...extraEnv },
    encoding: "utf8",
    windowsHide: true,
  });
  assert.notEqual(res.status, 0, `expected CLI failure: ${args.join(" ")}`);
  return JSON.parse(res.stderr);
}

test("hail peek machine/agent proxies { op: 'peek' } over --via connect and honors HAIL_PEEK_DISABLE + delegation/role bounds", () => {
  const laptopHome = makeTempDir("hail-peek-remote-laptop-");
  const vpsHome = makeTempDir("hail-peek-remote-vps-");
  const prevMachine = process.env.HAIL_MACHINE_NAME;
  process.env.HAIL_MACHINE_NAME = "laptop";
  const harnessRegistry = createHarnessRegistry();
  const laptopStore = openStore(laptopHome);
  const vpsStore = openStore(vpsHome);
  try {
    addMachine({
      name: "vps",
      via: `"${process.execPath}" "${CLI_PATH}" connect --home "${vpsHome}"`,
      explicitHome: laptopHome,
    });
    const vpsPi = { session_id: "vps-pi-1", name: "pi-worker", harness: "pi", cwd: "/srv/app" };
    registerAgent(vpsStore, vpsPi, { status: "idle" });
    registerAgent(
      laptopStore,
      { session_id: "cli-observer", name: "observer", harness: "cli", cwd: REPO_ROOT },
      { status: "idle" }
    );

    // 跨機唯讀觀測：本機無此 target session，經 { op: "peek" } 取得遠端結果（store-only，不喚醒對端）
    const res = JSON.parse(
      runPeek(laptopHome, ["vps/pi-worker", "--session", "cli-observer", "--name", "observer", "--harness", "cli", "--json"])
    );
    assert.equal(res.ok, true);
    assert.equal(res.target, "pi-worker");
    assert.equal(res.session_id, "vps-pi-1");
    assert.equal(res.harness, "pi");
    assert.equal(res.status, "idle");
    assert.equal(res.source, "store-only");
    assert.equal(res.peek_disabled, false);
    assert.equal(res.entries.length, 0);
    // 遠端目標仍為 idle（peek 不喚醒對端）
    assert.equal(
      JSON.parse(runCli(vpsHome, ["who", "--session", "vps-pi-1", "--harness", "pi", "--json"])).find(
        (s) => s.session_id === "vps-pi-1"
      ).status,
      "idle"
    );

    // HAIL_PEEK_DISABLE=1：呼叫端環境即遮蔽內容（紅線由呼叫端傳給遠端）
    const redacted = JSON.parse(
      runPeek(
        laptopHome,
        ["vps/pi-worker", "--session", "cli-observer", "--name", "observer", "--harness", "cli", "--json"],
        { HAIL_PEEK_DISABLE: "1" }
      )
    );
    assert.equal(redacted.peek_disabled, true);
    assert.equal(redacted.source, "store-only");
    assert.ok(redacted.limitations.includes("content_redacted:HAIL_PEEK_DISABLE"));
    assert.equal(redacted.entries.length, 0);

    // 遠端目標不存在 → 遠端錯誤碼經 transport 回傳（target_not_found）
    const notFound = runCliExpectFail(laptopHome, [
      "peek",
      "vps/nobody",
      "--session",
      "cli-observer",
      "--name",
      "observer",
      "--harness",
      "cli",
      "--json",
    ]);
    assert.equal(notFound.code, "target_not_found");

    // 父子委託邊界：--no-peek 的子 session 不得呼叫跨機 peek（本機先攔）
    runCli(laptopHome, [
      "reg",
      "--session",
      "cli-child",
      "--name",
      "child",
      "--harness",
      "cli",
      "--parent",
      "cli-observer",
      "--no-peek",
      "--json",
    ]);
    const delegErr = runCliExpectFail(laptopHome, [
      "peek",
      "vps/pi-worker",
      "--session",
      "cli-child",
      "--name",
      "child",
      "--harness",
      "cli",
      "--json",
    ]);
    assert.equal(delegErr.code, "delegation_peek_denied");

    // writer 角色不可讀／不可 peek（含跨機）
    runCli(laptopHome, [
      "reg",
      "--session",
      "cli-writer",
      "--name",
      "writer",
      "--harness",
      "cli",
      "--role",
      "writer",
      "--json",
    ]);
    const writerErr = runCliExpectFail(laptopHome, [
      "peek",
      "vps/pi-worker",
      "--session",
      "cli-writer",
      "--name",
      "writer",
      "--harness",
      "cli",
      "--json",
    ]);
    assert.equal(writerErr.code, "forbidden_role");
  } finally {
    vpsStore.close();
    laptopStore.close();
    if (prevMachine === undefined) delete process.env.HAIL_MACHINE_NAME;
    else process.env.HAIL_MACHINE_NAME = prevMachine;
    cleanupDirs([laptopHome, vpsHome]);
  }
});
