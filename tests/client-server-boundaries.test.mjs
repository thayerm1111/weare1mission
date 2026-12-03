import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const root = process.cwd();
const config = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
const options = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, root).options;
const sources = new Map();
const sourceOf = (file) => {
  if (!sources.has(file)) sources.set(file, ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true));
  return sources.get(file);
};
const sourceFiles = (folder) => fs.readdirSync(folder, { withFileTypes: true }).flatMap((item) => {
  const file = path.join(folder, item.name);
  return item.isDirectory() ? sourceFiles(file) : /\.[cm]?[jt]sx?$/.test(file) ? [file] : [];
});

/** Follow actual runtime imports; type-only imports never enter browser output. */
function dependencies(file) {
  const found = [];
  const add = (specifier) => {
    if (!specifier || !ts.isStringLiteral(specifier)) return;
    const target = ts.resolveModuleName(specifier.text, file, options, ts.sys).resolvedModule?.resolvedFileName;
    if (target && target.startsWith(root + path.sep) && !target.includes(path.sep + "node_modules" + path.sep) && /\.[cm]?[jt]sx?$/.test(target)) found.push(target);
  };
  for (const statement of sourceOf(file).statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly) continue;
      const named = clause?.namedBindings;
      if (!clause?.name && named && ts.isNamedImports(named) && named.elements.length && named.elements.every((item) => item.isTypeOnly)) continue;
      add(statement.moduleSpecifier);
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const named = statement.exportClause;
      if (named && ts.isNamedExports(named) && named.elements.length && named.elements.every((item) => item.isTypeOnly)) continue;
      add(statement.moduleSpecifier);
    }
  }
  const visit = (node) => {
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === "require")) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(sourceOf(file));
  return found;
}

test("browser import graphs cannot include privileged clients, strategy generators, or private AI prompts", () => {
  const clients = sourceFiles(path.join(root, "src")).filter((file) => sourceOf(file).statements.some((statement) =>
    ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text === "use client"));
  assert.ok(clients.length > 0, "the boundary check must discover real client entry points");
  const reached = new Map();
  const queue = clients.map((file) => [file, []]);
  while (queue.length) {
    const [file, ancestors] = queue.shift();
    if (reached.has(file)) continue;
    reached.set(file, ancestors);
    for (const dependency of dependencies(file)) queue.push([dependency, [...ancestors, file]]);
  }
  const serverFiles = [
    "src/lib/supabase/admin.ts",
    "src/lib/adminBilling.ts",
    "src/lib/strata/engine.ts",
    "src/lib/strata/generate.ts",
    "src/lib/strata/presentation.ts",
    "src/lib/strata/server.ts",
    "src/lib/genxCompute.ts",
    "src/lib/atlas/brain.ts",
    "command-center/brain/prompt.ts",
  ];
  for (const relative of serverFiles) {
    const file = path.join(root, relative);
    assert.ok(fs.existsSync(file), `Protected source must exist: ${relative}`);
    const trace = reached.get(file);
    assert.equal(trace, undefined, `Private module reached from browser: ${[...(trace ?? []), file].map((part) => path.relative(root, part)).join(" -> ")}`);
  }
});
