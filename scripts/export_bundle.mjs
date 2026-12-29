#!/usr/bin/env node
/**
 * Export gnomad-carrier-frequency package metadata & CLI validation schema
 * as a sealed results-bundle/v1 package for gnomad-carrier-frequency-manuscript.
 *
 * Usage:
 *   node scripts/export_bundle.mjs
 *   node scripts/export_bundle.mjs --version 1.10.0-meta --out dist/gcf-1.10.0-meta.tar.gz --strict
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const opts = {
    version: "",
    stageDir: "dist/bundle",
    out: "",
    strict: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--version" && argv[i + 1]) {
      opts.version = argv[++i];
    } else if (a === "--stage-dir" && argv[i + 1]) {
      opts.stageDir = argv[++i];
    } else if (a === "--out" && argv[i + 1]) {
      opts.out = argv[++i];
    } else if (a === "--strict") {
      opts.strict = true;
    }
  }
  return opts;
}

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8"));
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function gitShortSha() {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "--short=12", "HEAD"], {
      encoding: "utf8",
    }).trim();
  } catch {
    return "unknown";
  }
}

function csvEscape(val) {
  const s = String(val ?? "");
  if (/[",\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function writeCsv(filePath, headers, rows) {
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => csvEscape(row[h])).join(","));
  }
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

function toYaml(obj, indent = 0) {
  const pad = " ".repeat(indent);
  const lines = [];
  for (const [key, val] of Object.entries(obj)) {
    if (val === null || val === undefined) {
      lines.push(`${pad}${key}: null`);
    } else if (Array.isArray(val)) {
      if (val.length === 0) {
        lines.push(`${pad}${key}: []`);
      } else if (val.every((x) => typeof x !== "object" || x === null)) {
        lines.push(`${pad}${key}:`);
        for (const item of val) {
          lines.push(`${pad}  - ${typeof item === "string" ? JSON.stringify(item) : String(item)}`);
        }
      } else {
        lines.push(`${pad}${key}:`);
        for (const item of val) {
          const entries = Object.entries(item);
          entries.forEach(([ek, ev], idx) => {
            const prefix = idx === 0 ? `${pad}  - ` : `${pad}    `;
            lines.push(`${prefix}${ek}: ${typeof ev === "string" ? JSON.stringify(ev) : String(ev)}`);
          });
        }
      }
    } else if (typeof val === "object") {
      lines.push(`${pad}${key}:`);
      lines.push(toYaml(val, indent + 2));
    } else if (typeof val === "string") {
      lines.push(`${pad}${key}: ${JSON.stringify(val)}`);
    } else {
      lines.push(`${pad}${key}: ${String(val)}`);
    }
  }
  return lines.join("\n");
}

function main() {
  const opts = parseArgs(process.argv);

  const rootPkg = readJson("package.json");
  const corePkg = readJson("packages/core/package.json");
  const cliPkg = readJson("packages/cli/package.json");
  const gnomadCfg = readJson("packages/core/src/config/gnomad.json");

  const version = opts.version || `${rootPkg.version}-meta`;
  const stageDir = path.resolve(REPO_ROOT, opts.stageDir);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(stageDir, "tables"), { recursive: true });

  // Templates & locales
  const tplDir = path.join(REPO_ROOT, "packages/core/src/config/templates");
  const tplFiles = fs
    .readdirSync(tplDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const locales = tplFiles.map((f) => path.basename(f, ".json"));
  const enTpl = JSON.parse(fs.readFileSync(path.join(tplDir, "en.json"), "utf8"));
  const perspectives = Object.keys(enTpl.perspectives || {}).sort();
  const firstPerspective = perspectives[0] ? enTpl.perspectives[perspectives[0]] : {};
  const sectionsPerPerspective = Object.keys(firstPerspective.sections || {}).length;

  // Curated gene configs
  const geneDir = path.join(REPO_ROOT, "configs/genes");
  const geneFiles = fs.existsSync(geneDir)
    ? fs
        .readdirSync(geneDir)
        .filter((f) => f.endsWith(".json"))
        .sort()
    : [];
  const geneConfigRows = geneFiles.map((f) => ({
    gene: path.basename(f, ".json"),
    filename: f,
    sha256_short: sha256File(path.join(geneDir, f)).slice(0, 12),
  }));

  // gnomAD versions & populations
  const versionsMap = gnomadCfg.versions || {};
  const versionKeys = Object.keys(versionsMap).sort();
  const versionRows = versionKeys.map((k) => {
    const v = versionsMap[k];
    return {
      version: v.version,
      display_name: v.displayName,
      dataset_id: v.datasetId,
      reference_genome: v.referenceGenome,
      n_populations: (v.populations || []).length,
    };
  });
  const v4Pops = (versionsMap.v4?.populations || []).map((p) => ({
    code: p.code,
    label: p.label,
  }));

  // CLI commands & validation schema contract
  const cmdDir = path.join(REPO_ROOT, "packages/cli/src/commands");
  const cliCommands = fs
    .readdirSync(cmdDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => path.basename(f, ".ts"))
    .sort();
  const cliCommandRows = cliCommands.map((name) => ({
    command: name,
    binary: Object.keys(cliPkg.bin || {})[0] || "gnomad-cf",
    package: cliPkg.name,
  }));

  writeCsv(
    path.join(stageDir, "tables/gnomad_versions.csv"),
    ["version", "display_name", "dataset_id", "reference_genome", "n_populations"],
    versionRows,
  );
  writeCsv(path.join(stageDir, "tables/populations_v4.csv"), ["code", "label"], v4Pops);
  writeCsv(
    path.join(stageDir, "tables/gene_configs.csv"),
    ["gene", "filename", "sha256_short"],
    geneConfigRows,
  );
  writeCsv(
    path.join(stageDir, "tables/cli_commands.csv"),
    ["command", "binary", "package"],
    cliCommandRows,
  );

  const metrics = {
    schema: "results-bundle/v1",
    bundle_id: "gnomad-carrier-frequency",
    version,
    package: {
      name: rootPkg.name,
      version: rootPkg.version,
      core_package: corePkg.name,
      core_version: corePkg.version,
      cli_package: cliPkg.name,
      cli_version: cliPkg.version,
      cli_binary: Object.keys(cliPkg.bin || {})[0] || "gnomad-cf",
      license: "MIT",
      commit_short: gitShortSha(),
    },
    gnomad: {
      default_version: gnomadCfg.defaultVersion || "v4",
      n_versions: versionKeys.length,
      versions: versionKeys,
      n_populations_v4: v4Pops.length,
      population_codes_v4: v4Pops.map((p) => p.code),
    },
    templates: {
      n_locales: locales.length,
      locales,
      n_perspectives: perspectives.length,
      perspectives,
      n_sections_per_perspective: sectionsPerPerspective,
    },
    gene_configs: {
      n_curated_genes: geneConfigRows.length,
      genes: geneConfigRows.map((r) => r.gene),
    },
    cli: {
      n_commands: cliCommands.length,
      commands: cliCommands,
      validation_schema_version: "1.0.0",
      output_formats: ["json", "tsv", "text", "svg", "clinical"],
    },
  };

  fs.writeFileSync(
    path.join(stageDir, "manuscript_results.yml"),
    `${toYaml(metrics)}\n`,
    "utf8",
  );

  const packArgs = [
    "bundle",
    "pack",
    stageDir,
    "--id",
    "gnomad-carrier-frequency",
    "--version",
    version,
    "--namespace",
    "gcf",
    "--archetype",
    "software-benchmark",
    "--producer-repo",
    "https://github.com/berntpopp/gnomad-carrier-frequency",
    "--ro-crate",
  ];
  if (opts.out) {
    packArgs.push("--out", path.resolve(REPO_ROOT, opts.out));
  }
  if (opts.strict) {
    packArgs.push("--strict");
  }

  execFileSync("mskit", packArgs, { stdio: "inherit" });
}

main();
