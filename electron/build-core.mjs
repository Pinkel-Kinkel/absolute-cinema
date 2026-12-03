// Transpiles src/core/*.ts into electron/core/*.mjs using the installed typescript package.
// Electron 33 bundles Node 20, which cannot import .ts files natively; server/server.mjs falls
// back to electron/core/backend.mjs when direct .ts import fails.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_CORE = path.join(ROOT, 'src', 'core');
const OUT_CORE = path.join(ROOT, 'electron', 'core');

function rewriteTsImports(code) {
  return code
    .replace(/(\b(?:from|import)\s*['"])(\.\.?\/[^'"]+)\.ts(['"])/g, '$1$2.mjs$3')
    .replace(/(\bimport\s*\(\s*['"])(\.\.?\/[^'"]+)\.ts(['"]\s*\))/g, '$1$2.mjs$3');
}

export async function buildCore({ onlyIfStale = false } = {}) {
  const files = fs.readdirSync(SRC_CORE).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
  if (onlyIfStale && files.length > 0) {
    const upToDate = files.every((f) => {
      const srcPath = path.join(SRC_CORE, f);
      const outPath = path.join(OUT_CORE, f.replace(/\.ts$/, '.mjs'));
      if (!fs.existsSync(outPath)) return false;
      return fs.statSync(outPath).mtimeMs >= fs.statSync(srcPath).mtimeMs;
    });
    if (upToDate) return false;
  }

  const tsMod = await import('typescript');
  const ts = tsMod.default || tsMod;
  fs.mkdirSync(OUT_CORE, { recursive: true });

  for (const f of files) {
    const srcPath = path.join(SRC_CORE, f);
    const outPath = path.join(OUT_CORE, f.replace(/\.ts$/, '.mjs'));
    const source = fs.readFileSync(srcPath, 'utf8');
    const result = ts.transpileModule(source, {
      fileName: f,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        verbatimModuleSyntax: false,
      },
    });
    const out = `// Generated from src/core/${f} by electron/build-core.mjs — do not edit\n` + rewriteTsImports(result.outputText);
    fs.writeFileSync(outPath, out, 'utf8');
  }
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildCore();
}
