import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

const ROOT = process.cwd();
const SOURCE_ROOTS = ["src", "api", "lib"];
const OUTPUT = path.join(ROOT, "artifacts", "docs", "API_REFERENCE.md");
const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts"]);
const IGNORE = new Set(["node_modules", "dist", ".git", "coverage"]);

async function collectFiles(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries) {
    if (entry.isDirectory() && !IGNORE.has(entry.name)) {
      files.push(...await collectFiles(path.join(directory, entry.name)));
    } else if (entry.isFile() && EXTENSIONS.has(path.extname(entry.name))) {
      files.push(path.join(directory, entry.name));
    }
  }
  return files;
}

function hasExportModifier(node) {
  return (ts.canHaveModifiers(node)
    ? ts.getModifiers(node) ?? []
    : []).some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
}

function hasDefaultModifier(node) {
  return (ts.canHaveModifiers(node)
    ? ts.getModifiers(node) ?? []
    : []).some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword);
}

function commentText(node) {
  const docs = node.jsDoc ?? [];
  return docs
    .map(doc => typeof doc.comment === "string"
      ? doc.comment
      : Array.isArray(doc.comment)
        ? doc.comment.map(part => part.text).join("")
        : "")
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function declarationName(node) {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) return node.name.text;
  if (hasDefaultModifier(node)) return "default";
  return "(anonymous export)";
}

function exportedDeclarations(sourceFile) {
  const results = [];

  for (const statement of sourceFile.statements) {
    if (!hasExportModifier(statement)) continue;

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        results.push({
          name: declarationName(declaration),
          kind: "variable",
          signature: declaration.getText(sourceFile).replace(/\s+/g, " ").slice(0, 220),
          documentation: commentText(statement) || commentText(declaration),
        });
      }
      continue;
    }

    const supported = ts.isFunctionDeclaration(statement)
      || ts.isClassDeclaration(statement)
      || ts.isInterfaceDeclaration(statement)
      || ts.isTypeAliasDeclaration(statement)
      || ts.isEnumDeclaration(statement);

    if (supported) {
      results.push({
        name: declarationName(statement),
        kind: ts.SyntaxKind[statement.kind],
        signature: statement.getText(sourceFile).replace(/\s+/g, " ").slice(0, 220),
        documentation: commentText(statement),
      });
    }
  }

  return results;
}

const entries = [];
for (const root of SOURCE_ROOTS) {
  const files = await collectFiles(path.join(ROOT, root));
  for (const file of files) {
    const source = await readFile(file, "utf8");
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") || file.endsWith(".jsx")
        ? ts.ScriptKind.TSX
        : file.endsWith(".js") || file.endsWith(".jsx")
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS,
    );

    const declarations = exportedDeclarations(sourceFile);
    if (declarations.length) {
      entries.push({
        file: path.relative(ROOT, file).split(path.sep).join("/"),
        declarations,
      });
    }
  }
}

entries.sort((a, b) => a.file.localeCompare(b.file));
const total = entries.reduce((sum, entry) => sum + entry.declarations.length, 0);
const documented = entries.reduce(
  (sum, entry) => sum + entry.declarations.filter(item => item.documentation).length,
  0,
);
const coverage = total ? (documented / total) * 100 : 100;
const minimum = Number(process.env.DOCS_MIN_COVERAGE ?? 0);

const lines = [
  "# Referencia API — SystemDecode",
  "",
  "> Generado automáticamente desde el código fuente. No editar manualmente.",
  "",
  `- Declaraciones exportadas detectadas: **${total}**`,
  `- Declaraciones con JSDoc: **${documented}**`,
  `- Cobertura de docstrings: **${coverage.toFixed(1)}%**`,
  "",
  "Las entradas marcadas como pendientes necesitan docstrings. La presencia de una exportación no implica que sea una API pública estable.",
  "",
];

for (const entry of entries) {
  lines.push(`## ${entry.file}`, "");
  for (const item of entry.declarations) {
    lines.push(`### ${item.name}`, "");
    lines.push(`- Tipo: \`${item.kind}\``);
    lines.push(`- Firma: \`${item.signature.replace(/\`/g, "'")}\``);
    lines.push(
      item.documentation
        ? item.documentation
        : "> **Documentación pendiente:** añadir JSDoc con propósito, parámetros, retorno, errores y efectos secundarios.",
      "",
    );
  }
}

await mkdir(path.dirname(OUTPUT), { recursive: true });
await writeFile(OUTPUT, `${lines.join("\n").trim()}\n`, "utf8");
console.log(`API docs generated: ${path.relative(ROOT, OUTPUT)}`);
console.log(`JSDoc coverage: ${documented}/${total} (${coverage.toFixed(1)}%)`);

if (coverage < minimum) {
  console.error(`JSDoc coverage ${coverage.toFixed(1)}% is below DOCS_MIN_COVERAGE=${minimum}%`);
  process.exitCode = 1;
}
