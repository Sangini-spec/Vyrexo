const fs = require("fs");
const path = require("path");

const rootDir = path.resolve(__dirname, "..");
const frontendDir = path.join(rootDir, "frontend");
const frontendNextDir = path.join(frontendDir, ".next");
const rootNextDir = path.join(rootDir, ".next");

if (!fs.existsSync(frontendNextDir)) {
  console.error("[postbuild] Error: frontend/.next directory not found after build.");
  process.exit(1);
}

const srcStandaloneDir = path.join(frontendNextDir, "standalone");
const srcStaticDir = path.join(frontendNextDir, "static");

/**
 * Copy a directory or file recursively while dereferencing all symlinks
 * so ZERO broken or absolute symlinks exist in the standalone Cloud Run container.
 */
function copyDereferenced(src, dest, skipFn) {
  if (!fs.existsSync(src)) return;
  if (skipFn && skipFn(src)) return;
  const stat = fs.statSync(src); // follows symlinks
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyDereferenced(path.join(src, entry), path.join(dest, entry), skipFn);
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

/**
 * Flatten Bun's `.bun/<pkg>@<ver>/node_modules/<pkg>` store into standard top-level
 * `node_modules/<pkg>` directories with zero symlinks.
 */
function buildFlatNodeModules(srcNodeModules, destNodeModules) {
  fs.mkdirSync(destNodeModules, { recursive: true });
  if (!fs.existsSync(srcNodeModules)) return;

  const bunDir = path.join(srcNodeModules, ".bun");
  if (fs.existsSync(bunDir)) {
    const bunEntries = fs.readdirSync(bunDir, { withFileTypes: true });
    for (const bunEntry of bunEntries) {
      if (!bunEntry.isDirectory() || bunEntry.name === "node_modules") continue;
      const innerNm = path.join(bunDir, bunEntry.name, "node_modules");
      if (!fs.existsSync(innerNm)) continue;

      for (const pkgEntry of fs.readdirSync(innerNm, { withFileTypes: true })) {
        const pkgPath = path.join(innerNm, pkgEntry.name);
        if (pkgEntry.isSymbolicLink()) continue;

        if (pkgEntry.name.startsWith("@") && pkgEntry.isDirectory()) {
          for (const scopedEntry of fs.readdirSync(pkgPath, { withFileTypes: true })) {
            if (scopedEntry.isSymbolicLink()) continue;
            const scopedSrc = path.join(pkgPath, scopedEntry.name);
            const scopedDest = path.join(destNodeModules, pkgEntry.name, scopedEntry.name);
            if (!fs.existsSync(scopedDest)) {
              copyDereferenced(scopedSrc, scopedDest);
            }
          }
        } else if (pkgEntry.isDirectory()) {
          const pkgDest = path.join(destNodeModules, pkgEntry.name);
          if (!fs.existsSync(pkgDest)) {
            copyDereferenced(pkgPath, pkgDest);
          }
        }
      }
    }
  }

  for (const entry of fs.readdirSync(srcNodeModules, { withFileTypes: true })) {
    if (entry.name === ".bun" || entry.name === ".cache") continue;
    const srcPath = path.join(srcNodeModules, entry.name);
    const destPath = path.join(destNodeModules, entry.name);
    if (!fs.existsSync(destPath)) {
      copyDereferenced(srcPath, destPath);
    }
  }
}

/**
 * Extract normalized `node_modules/<pkg>/...` destination path for a file traced
 * inside either npm's flat `node_modules/` or Bun's `node_modules/.bun/<id>/node_modules/`.
 */
function toFlatNodeModulesRel(absFilePath) {
  const norm = absFilePath.replace(/\\/g, "/");
  const bunMarker = "/node_modules/.bun/";
  const bunIdx = norm.lastIndexOf(bunMarker);
  if (bunIdx !== -1) {
    const afterBun = norm.slice(bunIdx + bunMarker.length);
    const innerNmIdx = afterBun.indexOf("/node_modules/");
    if (innerNmIdx !== -1) {
      return afterBun.slice(innerNmIdx + "/node_modules/".length);
    }
  }
  const nmMarker = "/node_modules/";
  const nmIdx = norm.lastIndexOf(nmMarker);
  if (nmIdx !== -1) {
    return norm.slice(nmIdx + nmMarker.length);
  }
  return null;
}

function shouldSkipRuntimeFile(relPkgPath) {
  return (
    relPkgPath.startsWith("sharp/") ||
    relPkgPath.startsWith("@img/") ||
    relPkgPath.endsWith(".d.ts") ||
    relPkgPath.endsWith(".map") ||
    (relPkgPath.startsWith("next/dist/compiled/next-server/") &&
      relPkgPath.endsWith(".dev.js"))
  );
}

function collectNftFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) collectNftFiles(p, out);
    else if (entry.name.endsWith(".nft.json")) out.push(p);
  }
  return out;
}

/**
 * Assemble a minimal, flat, symlink-free `node_modules/` straight from Next's
 * generated `.nft.json` manifests plus the runtime server modules required by
 * `next/dist/server/lib/start-server`. Works identically with Bun and npm.
 */
function assembleRuntimeNodeModules(destNodeModules) {
  fs.mkdirSync(destNodeModules, { recursive: true });
  const copied = new Set();

  function copyFileToFlat(absSrc) {
    if (!fs.existsSync(absSrc)) return;
    const rel = toFlatNodeModulesRel(absSrc);
    if (!rel || shouldSkipRuntimeFile(rel) || copied.has(rel)) return;
    let stat;
    try {
      stat = fs.statSync(absSrc);
    } catch {
      return;
    }
    if (!stat.isFile()) return;
    const dest = path.join(destNodeModules, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(absSrc, dest);
    copied.add(rel);
  }

  function copyDirToFlat(srcDir) {
    if (!fs.existsSync(srcDir)) return;
    const stat = fs.statSync(srcDir);
    if (stat.isFile()) {
      copyFileToFlat(srcDir);
      return;
    }
    if (!stat.isDirectory()) return;
    for (const entry of fs.readdirSync(srcDir)) {
      copyDirToFlat(path.join(srcDir, entry));
    }
  }

  // 1. Copy every file referenced by Next's built-in server & route traces
  const nftPaths = [
    path.join(frontendNextDir, "next-server.js.nft.json"),
    path.join(frontendNextDir, "next-minimal-server.js.nft.json"),
    ...collectNftFiles(path.join(frontendNextDir, "server")),
  ];
  for (const nftPath of nftPaths) {
    if (!fs.existsSync(nftPath)) continue;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(nftPath, "utf8"));
    } catch {
      continue;
    }
    const baseDir = path.dirname(nftPath);
    for (const rel of parsed.files || []) {
      copyFileToFlat(path.resolve(baseDir, rel));
    }
  }

  // 2. Include start-server runtime modules omitted when `output: 'standalone'` is skipped
  let nextDir = null;
  try {
    const realNextPkg = fs.realpathSync(
      require.resolve("next/package.json", { paths: [frontendDir, rootDir] })
    );
    nextDir = path.dirname(realNextPkg);
  } catch {}

  if (nextDir) {
    for (const sub of [
      "package.json",
      "dist/server",
      "dist/shared",
      "dist/lib",
      "dist/client",
      "dist/pages",
      "dist/telemetry",
      "dist/trace",
      "dist/export/helpers",
      "dist/next-devtools",
      "dist/build",
      "dist/compiled/ws",
      "dist/compiled/debug",
      "dist/compiled/compression",
      "dist/compiled/commander",
      "dist/compiled/fresh",
      "dist/compiled/send",
      "dist/compiled/cookie",
      "dist/compiled/bytes",
      "dist/compiled/content-disposition",
      "dist/compiled/content-type",
      "dist/compiled/path-to-regexp",
      "dist/compiled/path-browserify",
      "dist/compiled/picomatch",
      "dist/compiled/nanoid",
      "dist/compiled/next-server",
      "dist/compiled/edge-runtime",
      "dist/compiled/@edge-runtime",
      "dist/compiled/@opentelemetry",
      "dist/compiled/@hapi/accept",
      "dist/compiled/@babel/runtime",
      "dist/compiled/async-retry",
      "dist/compiled/async-sema",
      "dist/compiled/ci-info",
      "dist/compiled/cli-select",
      "dist/compiled/comment-json",
      "dist/compiled/conf",
      "dist/compiled/cross-spawn",
      "dist/compiled/data-uri-to-buffer",
      "dist/compiled/find-up",
      "dist/compiled/p-limit",
      "dist/compiled/lru-cache",
      "dist/compiled/http-proxy-agent",
      "dist/compiled/https-proxy-agent",
      "dist/compiled/client-only",
      "dist/compiled/server-only",
      "dist/compiled/regenerator-runtime",
      "dist/compiled/glob",
      "dist/compiled/gzip-size",
      "dist/compiled/hash.js",
      "dist/compiled/http-proxy",
      "dist/compiled/image-detector",
      "dist/compiled/image-size",
      "dist/compiled/is-animated",
      "dist/compiled/is-docker",
      "dist/compiled/is-wsl",
      "dist/compiled/jest-worker",
      "dist/compiled/json5",
      "dist/compiled/jsonwebtoken",
      "dist/compiled/raw-body",
      "dist/compiled/safe-stable-stringify",
      "dist/compiled/semver",
      "dist/compiled/shell-quote",
      "dist/compiled/source-map",
      "dist/compiled/source-map08",
      "dist/compiled/stacktrace-parser",
      "dist/compiled/string-hash",
      "dist/compiled/strip-ansi",
      "dist/compiled/superstruct",
      "dist/compiled/tar",
      "dist/compiled/ua-parser-js",
      "dist/compiled/busboy",
      "dist/compiled/p-queue",
      "dist/compiled/react-is",
      "dist/compiled/watchpack",
      "dist/compiled/babel",
      "dist/compiled/babel-code-frame",
      "dist/compiled/web-vitals",
      "dist/compiled/zod",
      "dist/compiled/zod-validation-error",
    ]) {
      copyDirToFlat(path.join(nextDir, sub));
    }
  }

  // 3. Ensure core runtime packages and their transitive deps exist flat
  const skipPkgs = new Set([
    "sharp",
    "typescript",
    "@next/swc-linux-x64-gnu",
    "@next/swc-linux-x64-musl",
  ]);
  const seenPkgs = new Set();
  const queue = [
    "react",
    "react-dom",
    "client-only",
    "styled-jsx",
    "postcss",
    "caniuse-lite",
    "@next/env",
    "@swc/helpers",
  ].map((n) => [n, nextDir || frontendDir]);

  while (queue.length > 0) {
    const [pkgName, fromDir] = queue.shift();
    if (seenPkgs.has(pkgName) || skipPkgs.has(pkgName) || pkgName.startsWith("@img/")) continue;
    seenPkgs.add(pkgName);
    try {
      const realPkgJson = fs.realpathSync(
        require.resolve(`${pkgName}/package.json`, { paths: [fromDir, frontendDir, rootDir] })
      );
      const pkgDir = path.dirname(realPkgJson);
      copyDirToFlat(pkgDir);
      const pkg = JSON.parse(fs.readFileSync(realPkgJson, "utf8"));
      for (const dep of Object.keys(pkg.dependencies || {})) {
        if (!seenPkgs.has(dep)) queue.push([dep, pkgDir]);
      }
    } catch {}
  }
}

/**
 * Generate the standalone server.js entry point from Next's required-server-files.json.
 */
function writeStandaloneServerJs(destFile) {
  const reqFilesPath = path.join(frontendNextDir, "required-server-files.json");
  let nextConfig = {};
  if (fs.existsSync(reqFilesPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(reqFilesPath, "utf8"));
      nextConfig = { ...(parsed.config || {}) };
    } catch {}
  }
  nextConfig.output = "standalone";
  nextConfig.distDir = "./.next";

  const content = `const path = require("path");

const dir = path.join(__dirname);

process.env.NODE_ENV = "production";
process.chdir(__dirname);

const currentPort = parseInt(process.env.PORT, 10) || 3000;
const hostname = process.env.HOSTNAME || "0.0.0.0";

let keepAliveTimeout = parseInt(process.env.KEEP_ALIVE_TIMEOUT, 10);
const nextConfig = ${JSON.stringify(nextConfig)};

process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(nextConfig);

require("next");
const { startServer } = require("next/dist/server/lib/start-server");

if (
  Number.isNaN(keepAliveTimeout) ||
  !Number.isFinite(keepAliveTimeout) ||
  keepAliveTimeout < 0
) {
  keepAliveTimeout = undefined;
}

startServer({
  dir,
  isDev: false,
  config: nextConfig,
  hostname,
  port: currentPort,
  allowRetry: false,
  keepAliveTimeout,
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
`;
  fs.writeFileSync(destFile, content, "utf8");
}

// Prepare a clean, flat standalone staging directory
const stagingStandalone = path.join(rootDir, ".next-standalone-staging");
if (fs.existsSync(stagingStandalone)) {
  fs.rmSync(stagingStandalone, { recursive: true, force: true });
}
fs.mkdirSync(stagingStandalone, { recursive: true });

const hasNextStandalone = fs.existsSync(srcStandaloneDir);
const nestedFrontendDir = path.join(srcStandaloneDir, "frontend");
const appSourceDir =
  hasNextStandalone && fs.existsSync(path.join(nestedFrontendDir, "server.js"))
    ? nestedFrontendDir
    : srcStandaloneDir;

// 1. Copy or generate server.js directly at root of standalone
if (hasNextStandalone && fs.existsSync(path.join(appSourceDir, "server.js"))) {
  copyDereferenced(
    path.join(appSourceDir, "server.js"),
    path.join(stagingStandalone, "server.js")
  );
} else {
  writeStandaloneServerJs(path.join(stagingStandalone, "server.js"));
}

// 2. Copy .next server build artifacts into standalone/.next (skip cache/trace/standalone)
const nextArtifactSrc = hasNextStandalone
  ? path.join(appSourceDir, ".next")
  : frontendNextDir;
copyDereferenced(
  nextArtifactSrc,
  path.join(stagingStandalone, ".next"),
  (p) => {
    const base = path.basename(p);
    return (
      base === "cache" ||
      base === "standalone" ||
      base === "diagnostics" ||
      base === "types" ||
      base === "trace" ||
      p.endsWith(".nft.json")
    );
  }
);

// 3. Copy static assets into standalone/.next/static
copyDereferenced(srcStaticDir, path.join(stagingStandalone, ".next", "static"));

// 4. Copy public assets from both root/public and frontend/public into standalone/public and root/public
const rootPublicDir = path.join(rootDir, "public");
const frontendPublicDir = path.join(frontendDir, "public");
copyDereferenced(rootPublicDir, path.join(stagingStandalone, "public"));
copyDereferenced(frontendPublicDir, path.join(stagingStandalone, "public"));
copyDereferenced(frontendPublicDir, rootPublicDir);

// 5. Copy optional helper scripts (e.g., synthesize.cjs)
const scriptsSrc =
  hasNextStandalone && fs.existsSync(path.join(appSourceDir, "scripts"))
    ? path.join(appSourceDir, "scripts")
    : path.join(frontendDir, "scripts");
if (fs.existsSync(scriptsSrc)) {
  copyDereferenced(scriptsSrc, path.join(stagingStandalone, "scripts"));
}

// 5b. Sync session-projects.json inside /.data from /workspaces/session-*/.vyrexo-project.json
// and copy /.data + /workspaces/session-* into standalone so deployed Cloud Run preserves
// user profiles, chat sessions, chat histories, and workspace projects.
const rootDataDir = path.join(rootDir, ".data");
const rootWorkspacesDir = path.join(rootDir, "workspaces");
if (fs.existsSync(rootWorkspacesDir)) {
  const sessionProjectsMap = {};
  const sessionProjectsPath = path.join(rootDataDir, "session-projects.json");
  if (fs.existsSync(sessionProjectsPath)) {
    try {
      Object.assign(
        sessionProjectsMap,
        JSON.parse(fs.readFileSync(sessionProjectsPath, "utf8"))
      );
    } catch {}
  }

  for (const entry of fs.readdirSync(rootWorkspacesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("session-")) continue;
    const srcWs = path.join(rootWorkspacesDir, entry.name);
    const destWs = path.join(stagingStandalone, "workspaces", entry.name);
    copyDereferenced(srcWs, destWs);

    const metaPath = path.join(srcWs, ".vyrexo-project.json");
    if (fs.existsSync(metaPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
        if (parsed && (parsed.project || parsed.connected)) {
          sessionProjectsMap[entry.name] = {
            project: parsed.project,
            connected: parsed.connected,
          };
        }
      } catch {}
    }
  }

  if (Object.keys(sessionProjectsMap).length > 0) {
    fs.mkdirSync(rootDataDir, { recursive: true });
    fs.writeFileSync(
      sessionProjectsPath,
      JSON.stringify(sessionProjectsMap, null, 2) + "\n",
      "utf8"
    );
  }
}

// Ensure active ElevenLabs v2 config is persisted in /.data/ai-config.json so deployed Cloud Run has sub-second TTS
const envElevenKey = (
  process.env.ELEVEN_LABS_API_KEY ||
  process.env.ELEVENLABS_API_KEY ||
  process.env.XI_API_KEY ||
  ""
).trim();
if (envElevenKey) {
  fs.mkdirSync(rootDataDir, { recursive: true });
  const aiConfigPath = path.join(rootDataDir, "ai-config.json");
  let aiConfig = {};
  if (fs.existsSync(aiConfigPath)) {
    try {
      aiConfig = JSON.parse(fs.readFileSync(aiConfigPath, "utf8"));
    } catch {}
  }
  if (!aiConfig.elevenLabsApiKey) {
    aiConfig.elevenLabsApiKey = envElevenKey;
  }
  aiConfig.elevenLabsModel = "eleven_turbo_v2_5";
  aiConfig.updatedAt = new Date().toISOString();
  fs.writeFileSync(aiConfigPath, JSON.stringify(aiConfig, null, 2) + "\n", "utf8");
}

if (fs.existsSync(rootDataDir)) {
  copyDereferenced(rootDataDir, path.join(stagingStandalone, ".data"));
}

// 6. Flatten & dereference runtime node_modules so zero symlinks exist
const destNodeModules = path.join(stagingStandalone, "node_modules");
if (hasNextStandalone) {
  buildFlatNodeModules(path.join(srcStandaloneDir, "node_modules"), destNodeModules);
  if (appSourceDir !== srcStandaloneDir) {
    buildFlatNodeModules(path.join(appSourceDir, "node_modules"), destNodeModules);
  }
} else {
  assembleRuntimeNodeModules(destNodeModules);
}

// 7. Write clean production package.json for standalone root
const standalonePkg = {
  name: "vyrexo-standalone",
  version: "0.1.0",
  private: true,
  scripts: {
    start: "node server.js",
  },
};
fs.writeFileSync(
  path.join(stagingStandalone, "package.json"),
  JSON.stringify(standalonePkg, null, 2) + "\n",
  "utf8"
);

/**
 * Mirror immutable build artifacts using hardlinks (same filesystem, zero symlinks)
 * with copyFileSync fallback; mutable runtime dirs (.data, workspaces) are copied independently.
 */
function mirrorStandaloneFast(src, dest, isRootLevel = true) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      const childSrc = path.join(src, entry);
      const childDest = path.join(dest, entry);
      if (isRootLevel && (entry === ".data" || entry === "workspaces")) {
        copyDereferenced(childSrc, childDest);
      } else {
        mirrorStandaloneFast(childSrc, childDest, false);
      }
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    try {
      fs.linkSync(src, dest);
    } catch {
      fs.copyFileSync(src, dest);
    }
  }
}

// 8. Populate root /.next/standalone and /.next/static
if (fs.existsSync(rootNextDir)) {
  fs.rmSync(rootNextDir, { recursive: true, force: true });
}
fs.mkdirSync(rootNextDir, { recursive: true });
mirrorStandaloneFast(stagingStandalone, path.join(rootNextDir, "standalone"));
copyDereferenced(srcStaticDir, path.join(rootNextDir, "static"));

// Also replace frontend/.next/standalone with the clean flat standalone directory
if (fs.existsSync(srcStandaloneDir)) {
  fs.rmSync(srcStandaloneDir, { recursive: true, force: true });
}
fs.renameSync(stagingStandalone, srcStandaloneDir);

console.log(
  "[postbuild] Prepared flat, symlink-free .next/standalone and .next/static artifacts for Cloud Run."
);
