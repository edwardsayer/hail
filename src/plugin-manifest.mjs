import fs from "node:fs";
import path from "node:path";

/**
 * Top-level keys permitted by agent-plugins.org v1.0.0 specification.
 * Tool-specific fields belong under `extensions["dev.hail"]`, never top-level.
 */
export const ALLOWED_PLUGIN_TOP_LEVEL_KEYS = new Set([
  "$schema",
  "schemaVersion",
  "name",
  "version",
  "description",
  "author",
  "license",
  "homepage",
  "repository",
  "keywords",
  "skills",
  "commands",
  "hooks",
  "mcpServers",
  "lspServers",
  "agents",
  "extensions",
]);

export function loadPluginManifest(rootDir) {
  const manifestPath = path.join(rootDir, "plugin.json");
  const raw = fs.readFileSync(manifestPath, "utf8");
  return JSON.parse(raw);
}

export function validatePluginManifest(
  manifest,
  { rootDir, packageJson, harnessRegistry, workspaceRegistry, transportRegistry } = {}
) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { ok: false, errors: ["Manifest must be a JSON object."] };
  }

  for (const key of Object.keys(manifest)) {
    if (!ALLOWED_PLUGIN_TOP_LEVEL_KEYS.has(key)) {
      errors.push(`Disallowed non-standard top-level key: ${key}`);
    }
  }

  if (manifest.schemaVersion !== "1.0.0") {
    errors.push(`Expected schemaVersion "1.0.0", got ${JSON.stringify(manifest.schemaVersion)}`);
  }
  if (typeof manifest.name !== "string" || !manifest.name.trim()) {
    errors.push("Missing non-empty manifest.name");
  }
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    errors.push("Missing non-empty manifest.version");
  } else if (packageJson?.version && manifest.version !== packageJson.version) {
    errors.push(`Version mismatch: plugin.json=${manifest.version} vs package.json=${packageJson.version}`);
  }
  if (typeof manifest.description !== "string" || !manifest.description.trim()) {
    errors.push("Missing non-empty manifest.description");
  }

  if (!Array.isArray(manifest.skills) || manifest.skills.length === 0) {
    errors.push("manifest.skills must be a non-empty array of skill directories");
  } else if (rootDir) {
    for (const relSkill of manifest.skills) {
      const skillFile = path.resolve(rootDir, String(relSkill || ""), "SKILL.md");
      if (!fs.existsSync(skillFile)) {
        errors.push(`Missing SKILL.md for declared skill entry "${relSkill}" (${skillFile})`);
      }
    }
  }

  const hailExt = manifest.extensions?.["dev.hail"];
  if (!hailExt || typeof hailExt !== "object") {
    errors.push('Missing extensions["dev.hail"] metadata object');
  } else {
    if (typeof hailExt.cli !== "string" || !hailExt.cli.trim()) {
      errors.push('Missing extensions["dev.hail"].cli');
    } else if (rootDir) {
      const cliFile = path.resolve(rootDir, hailExt.cli);
      if (!fs.existsSync(cliFile)) {
        errors.push(`Missing CLI entrypoint at ${cliFile}`);
      }
    }

    const compareLists = (label, declared, liveRegistry) => {
      if (!liveRegistry) return;
      const expected = liveRegistry
        .list()
        .map((x) => x.id)
        .sort();
      const actual = Array.isArray(declared) ? [...declared].sort() : [];
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        errors.push(`${label} mismatch: declared=${JSON.stringify(actual)} vs registry=${JSON.stringify(expected)}`);
      }
    };

    compareLists("harnesses", hailExt.harnesses, harnessRegistry);
    compareLists("workspaces", hailExt.workspaces, workspaceRegistry);
    compareLists("transports", hailExt.transports, transportRegistry);
  }

  return { ok: errors.length === 0, errors };
}
