import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { builtinModules } from "node:module";
import ts from "typescript";

const ROOT = process.cwd();
const OUTPUT = path.join(ROOT, "docs/architecture/GRAFO_TOPOLOGICO.json");
const TSCONFIG = path.join(ROOT, "tsconfig.json");

const SCAN_DIRS = ["api", "lib", "src", "scripts", "supabase"];

const SOURCE_EXTENSIONS = new Set([
  ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"
]);

const RESOURCE_EXTENSIONS = new Set([
  ".css", ".scss", ".sass", ".less",
  ".svg", ".png", ".jpg", ".jpeg", ".webp",
  ".gif", ".ico", ".woff", ".woff2", ".ttf"
]);

const EXCLUDED_DIRS = new Set([
  "node_modules", ".git", "dist", "coverage", ".next"
]);

const NATIVE_MODULES = new Set(builtinModules);

const relative = (file) =>
  path.relative(ROOT, file).split(path.sep).join("/");

const isInsideRoot = (file) => {
  const rel = path.relative(ROOT, file);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

function collectFiles(directory) {
  if (!fs.existsSync(directory)) return [];

  const result = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) {
        result.push(...collectFiles(fullPath));
      }
      continue;
    }

    if (!entry.isFile()) continue;

    const ext = path.extname(entry.name).toLowerCase();

    if (
      SOURCE_EXTENSIONS.has(ext) ||
      (directory.includes("supabase") && ext === ".sql")
    ) {
      result.push(fullPath);
    }
  }

  return result;
}

const files = [...new Set(
  SCAN_DIRS.flatMap((dir) => collectFiles(path.join(ROOT, dir)))
)].sort();

const nodes = new Map();
const edges = [];
const unresolved = [];
const externalDependencies = [];
const resourceDependencies = [];
const candidates = [];

function addNode(id, type, extra = {}) {
  const existing = nodes.get(id);

  if (!existing) {
    nodes.set(id, { id, type, ...extra });
    return;
  }

  // Una definición local prevalece sobre una referencia externa inferida.
  if (
    existing.type === "database_table_reference" &&
    type === "database_table"
  ) {
    nodes.set(id, { ...existing, type, ...extra });
  }
}

function addEdge(
  from,
  to,
  type,
  file,
  line,
  status = "static_detected",
  detectionMethod = "typescript_compiler_api"
) {
  edges.push({
    from,
    to,
    type,
    evidence: {
      source_file: relative(file),
      source_line: line,
      detection_method: detectionMethod,
      verification_status: status
    }
  });
}

function lineAt(source, position) {
  return source.getLineAndCharacterOfPosition(position).line + 1;
}

// Carga las opciones reales de tsconfig.json.
const configRead = ts.readConfigFile(TSCONFIG, ts.sys.readFile);

if (configRead.error) {
  throw new Error(
    `No se pudo leer tsconfig.json: ${
      ts.flattenDiagnosticMessageText(configRead.error.messageText, "\n")
    }`
  );
}

const parsedConfig = ts.parseJsonConfigFileContent(
  configRead.config,
  ts.sys,
  ROOT,
  undefined,
  TSCONFIG
);

if (parsedConfig.errors.length > 0) {
  throw new Error(
    parsedConfig.errors.map((error) =>
      ts.flattenDiagnosticMessageText(error.messageText, "\n")
    ).join("\n")
  );
}

const compilerOptions = {
  ...parsedConfig.options,
  allowJs: true,
  resolveJsonModule: true
};

function resolveResource(specifier, containingFile) {
  const ext = path.extname(specifier).toLowerCase();

  if (!RESOURCE_EXTENSIONS.has(ext)) return null;

  const candidates = [];

  if (specifier.startsWith(".")) {
    candidates.push(path.resolve(path.dirname(containingFile), specifier));
  } else if (specifier.startsWith("@/")) {
    // Alias declarado en vite.config.ts.
    candidates.push(path.resolve(ROOT, specifier.slice(2)));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && isInsideRoot(candidate)) {
      return relative(candidate);
    }
  }

  return null;
}

function resolveLocalModule(specifier, containingFile) {
  const result = ts.resolveModuleName(
    specifier,
    containingFile,
    compilerOptions,
    ts.sys
  ).resolvedModule;

  if (!result) return null;

  const resolved = path.resolve(result.resolvedFileName);

  if (!fs.existsSync(resolved)) return null;

  if (!isInsideRoot(resolved) || relative(resolved).startsWith("node_modules/")) {
    return {
      kind: "external",
      resolved: result.resolvedFileName
    };
  }

  const ext = path.extname(resolved).toLowerCase();

  if (!SOURCE_EXTENSIONS.has(ext)) {
    return {
      kind: "resource",
      target: relative(resolved)
    };
  }

  return {
    kind: "local",
    target: relative(resolved)
  };
}

function isNativeModule(specifier) {
  const normalized = specifier.replace(/^node:/, "");

  return (
    specifier.startsWith("node:") ||
    NATIVE_MODULES.has(specifier) ||
    NATIVE_MODULES.has(normalized)
  );
}

function isRelativeSpecifier(specifier) {
  return (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("@/")
  );
}

function inspectModule(specifier, file, line, relation) {
  const from = relative(file);

  if (isNativeModule(specifier)) {
    const name = specifier.replace(/^node:/, "");
    const id = `node_builtin:${name}`;

    addNode(id, "native_dependency", {
      module_specifier: specifier
    });

    addEdge(from, id, "native_import", file, line);
    return;
  }

  const resource = resolveResource(specifier, file);

  if (resource) {
    addNode(resource, "frontend_resource", {
      extension: path.extname(resource).toLowerCase()
    });

    addEdge(from, resource, "resource_import", file, line);
    resourceDependencies.push({
      source_file: from,
      source_line: line,
      specifier,
      target: resource,
      verification_status: "static_detected"
    });
    return;
  }

  const resolved = resolveLocalModule(specifier, file);

  if (resolved?.kind === "external") {
    const id = `external:${specifier}`;
    addNode(id, "external_package", { package_specifier: specifier });
    addEdge(from, id, "external_package_import", file, line);
    externalDependencies.push({
      source_file: from,
      source_line: line,
      specifier,
      verification_status: "static_detected"
    });
    return;
  }

  if (resolved?.kind === "local") {
    addEdge(from, resolved.target, relation, file, line);
    return;
  }

  if (resolved?.kind === "resource") {
    addNode(resolved.target, "frontend_resource", {
      extension: path.extname(resolved.target).toLowerCase()
    });

    addEdge(from, resolved.target, "resource_import", file, line);
    resourceDependencies.push({
      source_file: from,
      source_line: line,
      specifier,
      target: resolved.target,
      verification_status: "static_detected"
    });
    return;
  }

  // Los paquetes externos no son módulos locales sin resolver.
  if (!isRelativeSpecifier(specifier)) {
    const id = `package:${specifier}`;

    addNode(id, "external_package", {
      package_specifier: specifier
    });

    addEdge(from, id, "external_package_import", file, line);

    externalDependencies.push({
      source_file: from,
      source_line: line,
      specifier,
      verification_status: "static_detected"
    });
    return;
  }

  unresolved.push({
    source_file: from,
    source_line: line,
    specifier,
    relation,
    verification_status: "unresolved_local_reference"
  });
}

// Nodos correspondientes a archivos.
for (const file of files) {
  const id = relative(file);
  const ext = path.extname(file).toLowerCase();

  addNode(
    id,
    ext === ".sql" ? "database_migration" : "source_file",
    { extension: ext }
  );
}

// Extracción AST de imports y referencias de APIs de base de datos.
for (const file of files) {
  const ext = path.extname(file).toLowerCase();

  if (!SOURCE_EXTENSIONS.has(ext)) continue;

  const sourceText = fs.readFileSync(file, "utf8");

  const scriptKind =
    ext === ".tsx" || ext === ".jsx"
      ? ts.ScriptKind.TSX
      : ext === ".ts"
        ? ts.ScriptKind.TS
        : ts.ScriptKind.JS;

  const source = ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );

  const from = relative(file);

  // Se comprueba si el archivo importa child_process.
  const usesChildProcess = source.statements.some((statement) => {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      return ["child_process", "node:child_process"].includes(
        statement.moduleSpecifier.text
      );
    }

    return false;
  });

  function visit(node) {
    if (
      (ts.isImportDeclaration(node) ||
        ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      inspectModule(
        node.moduleSpecifier.text,
        file,
        lineAt(source, node.getStart()),
        ts.isImportDeclaration(node) ? "imports" : "re_exports"
      );
    }

    if (
      ts.isCallExpression(node) &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const expression = node.expression;
      const line = lineAt(source, node.getStart());

      if (expression.kind === ts.SyntaxKind.ImportKeyword) {
        inspectModule(node.arguments[0].text, file, line, "dynamic_import");
      } else if (
        ts.isIdentifier(expression) &&
        expression.text === "require"
      ) {
        inspectModule(node.arguments[0].text, file, line, "require");
      }

      // Referencia explícita a una función RPC.
      if (
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === "rpc"
      ) {
        const functionName = node.arguments[0].text;
        const id = `db:function:public.${functionName}`;

        addNode(id, "database_function_reference", {
          qualified_name: `public.${functionName}`
        });

        addEdge(
          from,
          id,
          "rpc_invocation",
          file,
          line,
          "static_detected",
          "typescript_ast"
        );
      }

      // Referencia explícita a una tabla mediante Supabase .from().
      if (
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === "from"
      ) {
        const tableName = node.arguments[0].text;
        const qualifiedName = tableName.includes(".")
          ? tableName
          : `public.${tableName}`;
        const id = `db:table:${qualifiedName}`;

        addNode(id, "database_table_reference", {
          qualified_name: qualifiedName
        });

        addEdge(
          from,
          id,
          "database_table_access",
          file,
          line,
          "static_detected",
          "typescript_ast"
        );
      }
    }

    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      const line = lineAt(source, node.getStart());

      // HTTP: candidato AST, no prueba de comunicación exitosa.
      const isFetch =
        ts.isIdentifier(expression) &&
        expression.text === "fetch";

      const isAxios =
        ts.isIdentifier(expression) &&
        expression.text === "axios";

      const isAxiosMethod =
        ts.isPropertyAccessExpression(expression) &&
        ts.isIdentifier(expression.expression) &&
        expression.expression.text === "axios";

      const isHttpRequest =
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === "request" &&
        ts.isIdentifier(expression.expression) &&
        ["http", "https"].includes(expression.expression.text);

      if (isFetch || isAxios || isAxiosMethod || isHttpRequest) {
        candidates.push({
          source_file: from,
          source_line: line,
          type: "http_candidate",
          matched_text: node.expression.getText(source),
          verification_status: "candidate_requires_review"
        });
      }

      // Solo se interpreta exec/spawn como subproceso si el archivo
      // importa explícitamente child_process.
      const isSubprocessCall =
        usesChildProcess &&
        ts.isIdentifier(expression) &&
        ["spawn", "exec", "execFile", "fork"].includes(expression.text);

      if (isSubprocessCall) {
        candidates.push({
          source_file: from,
          source_line: line,
          type: "subprocess_candidate",
          matched_text: expression.text,
          verification_status: "candidate_requires_review"
        });
      }

      // Inicialización de clientes de base de datos.
      const isCreateClient =
        ts.isIdentifier(expression) &&
        expression.text === "createClient";

      if (isCreateClient) {
        candidates.push({
          source_file: from,
          source_line: line,
          type: "database_client_candidate",
          matched_text: "createClient(",
          verification_status: "candidate_requires_review"
        });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(source);
}

// Normalización de identificadores SQL.
function normalizeSqlName(value) {
  return value
    .replaceAll('"', "")
    .replaceAll("`", "")
    .trim()
    .toLowerCase();
}

function qualifySqlName(value) {
  const normalized = normalizeSqlName(value);

  return normalized.includes(".")
    ? normalized
    : `public.${normalized}`;
}

function stripSqlComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--.*$/gm, "");
}

// Extracción de relaciones explícitas de las migraciones.
for (const file of files) {
  if (path.extname(file).toLowerCase() !== ".sql") continue;

  const sql = stripSqlComments(fs.readFileSync(file, "utf8"));
  const migrationId = relative(file);

  // CREATE TABLE y claves foráneas.
  const tablePattern =
    /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?((?:"?[\w]+"?\.)?"?[\w]+"?)\s*\(([\s\S]*?)\)\s*;/gi;

  for (const match of sql.matchAll(tablePattern)) {
    const tableName = qualifySqlName(match[1]);
    const tableId = `db:table:${tableName}`;
    const line = sql.slice(0, match.index).split("\n").length;

    addNode(tableId, "database_table", {
      qualified_name: tableName
    });

    addEdge(
      migrationId,
      tableId,
      "defines_table",
      file,
      line,
      "static_detected",
      "sql_pattern"
    );

    const foreignKeyPattern =
      /\breferences\s+((?:"?[\w]+"?\.)?"?[\w]+"?)/gi;

    for (const fk of match[2].matchAll(foreignKeyPattern)) {
      const targetName = qualifySqlName(fk[1]);
      const targetId = `db:table:${targetName}`;
      const fkLine =
        sql.slice(0, match.index + fk.index).split("\n").length;

      addNode(targetId, "database_table_reference", {
        qualified_name: targetName
      });

      addEdge(
        tableId,
        targetId,
        "foreign_key_reference",
        file,
        fkLine,
        "static_detected",
        "sql_pattern"
      );
    }
  }

  // CREATE FUNCTION.
  const functionPattern =
    /\bcreate\s+(?:or\s+replace\s+)?function\s+((?:"?[\w]+"?\.)?"?[\w]+"?)\s*\(/gi;

  for (const match of sql.matchAll(functionPattern)) {
    const functionName = qualifySqlName(match[1]);
    const functionId = `db:function:${functionName}`;
    const line = sql.slice(0, match.index).split("\n").length;

    addNode(functionId, "database_function", {
      qualified_name: functionName
    });

    addEdge(
      migrationId,
      functionId,
      "defines_function",
      file,
      line,
      "static_detected",
      "sql_pattern"
    );
  }

  // CREATE POLICY ... ON tabla.
  const policyPattern =
    /\bcreate\s+policy\s+"?([^"\s]+)"?\s+on\s+((?:"?[\w]+"?\.)?"?[\w]+"?)/gi;

  for (const match of sql.matchAll(policyPattern)) {
    const policyName = match[1];
    const tableName = qualifySqlName(match[2]);
    const policyId = `db:policy:${tableName}.${policyName}`;
    const tableId = `db:table:${tableName}`;
    const line = sql.slice(0, match.index).split("\n").length;

    addNode(policyId, "database_policy", {
      policy_name: policyName,
      table: tableName
    });

    addNode(tableId, "database_table_reference", {
      qualified_name: tableName
    });

    addEdge(
      migrationId,
      policyId,
      "defines_policy",
      file,
      line,
      "static_detected",
      "sql_pattern"
    );

    addEdge(
      policyId,
      tableId,
      "applies_to_table",
      file,
      line,
      "static_detected",
      "sql_pattern"
    );
  }

  // ALTER TABLE ... ENABLE ROW LEVEL SECURITY.
  const rlsPattern =
    /\balter\s+table\s+(?:if\s+exists\s+)?((?:"?[\w]+"?\.)?"?[\w]+"?)\s+enable\s+row\s+level\s+security/gi;

  for (const match of sql.matchAll(rlsPattern)) {
    const tableName = qualifySqlName(match[1]);
    const tableId = `db:table:${tableName}`;
    const line = sql.slice(0, match.index).split("\n").length;

    addNode(tableId, "database_table_reference", {
      qualified_name: tableName
    });

    addEdge(
      migrationId,
      tableId,
      "enables_row_level_security",
      file,
      line,
      "static_detected",
      "sql_pattern"
    );
  }
}

// Orden estable.
edges.sort((a, b) =>
  a.from.localeCompare(b.from) ||
  a.to.localeCompare(b.to) ||
  a.type.localeCompare(b.type) ||
  a.evidence.source_file.localeCompare(b.evidence.source_file) ||
  a.evidence.source_line - b.evidence.source_line ||
  a.evidence.detection_method.localeCompare(b.evidence.detection_method)
);

function classifyVertexScope(vertex) {
  const id = vertex.id;

  if (
    vertex.type === "database_migration" ||
    vertex.type.startsWith("database_")
  ) {
    return "database_schema";
  }

  if (
    vertex.type === "external_package" ||
    vertex.type === "native_dependency"
  ) {
    return "external_dependency";
  }

  if (vertex.type === "frontend_resource") {
    return "resource";
  }

  if (vertex.type === "source_file") {
    const isTestFile =
      /(^|\/)(__tests__|tests)(\/|$)/.test(id) ||
      /\.(test|spec)\.[^.]+$/.test(id);

    if (id.startsWith("scripts/") || isTestFile) {
      return "development";
    }

    if (
      id.startsWith("api/") ||
      id.startsWith("lib/") ||
      id.startsWith("src/")
    ) {
      return "production";
    }
  }

  return "unclassified";
}

const vertices = [...nodes.values()]
  .map((vertex) => ({
    ...vertex,
    architectural_scope: classifyVertexScope(vertex)
  }))
  .sort((a, b) => a.id.localeCompare(b.id));

const scopeCounts = Object.fromEntries(
  [...new Set(vertices.map((vertex) => vertex.architectural_scope))]
    .sort()
    .map((scope) => [
      scope,
      vertices.filter(
        (vertex) => vertex.architectural_scope === scope
      ).length
    ])
);

// Agrupar las evidencias por relación lógica.
const relationGroups = new Map();

for (const edge of edges) {
  const key = JSON.stringify([edge.from, edge.to, edge.type]);

  if (!relationGroups.has(key)) {
    relationGroups.set(key, {
      from: edge.from,
      to: edge.to,
      type: edge.type,
      evidence: []
    });
  }

  relationGroups.get(key).evidence.push(edge.evidence);
}

const empiricalEdges = [...relationGroups.entries()]
  .map(([key, relation]) => ({
    edge_id: `edge:${key}`,
    ...relation
  }))
  .sort((a, b) =>
    a.from.localeCompare(b.from) ||
    a.to.localeCompare(b.to) ||
    a.type.localeCompare(b.type)
  );

const evidenceCount = empiricalEdges.reduce(
  (total, edge) => total + edge.evidence.length,
  0
);

const multiEvidenceRelationCount = empiricalEdges.filter(
  (edge) => edge.evidence.length > 1
).length;

// El inverso conserva identidad y evidencias.
const inverseEdges = empiricalEdges.map((edge) => ({
  ...edge,
  from: edge.to,
  to: edge.from,
  original_direction: `${edge.from} -> ${edge.to}`
}));


// ============================================================
// INVARIANTES DE INTEGRIDAD DEL GRAFO EMPÍRICO
// ============================================================

function assertGraphInvariant(condition, message) {
  if (!condition) {
    throw new Error(`GRAPH_INVARIANT_FAILED: ${message}`);
  }
}

const vertexIds = new Set(vertices.map((vertex) => vertex.id));
const edgeIds = empiricalEdges.map((edge) => edge.edge_id);
const uniqueEdgeIds = new Set(edgeIds);

assertGraphInvariant(
  uniqueEdgeIds.size === empiricalEdges.length,
  "Existen edge_id duplicados."
);

assertGraphInvariant(
  empiricalEdges.every((edge) =>
    vertexIds.has(edge.from) && vertexIds.has(edge.to)
  ),
  "Existe una relación cuyo origen o destino no está declarado."
);

assertGraphInvariant(
  evidenceCount === edges.length,
  `Pérdida de evidencias: originales=${edges.length}, agrupadas=${evidenceCount}.`
);

assertGraphInvariant(
  empiricalEdges.every((edge) =>
    Array.isArray(edge.evidence) &&
    edge.evidence.length > 0 &&
    edge.evidence.every((item) =>
      typeof item.source_file === "string" &&
      Number.isInteger(item.source_line) &&
      typeof item.detection_method === "string" &&
      typeof item.verification_status === "string"
    )
  ),
  "Existe una relación con evidencias incompletas."
);

const expectedInverse = empiricalEdges.map((edge) => ({
  from: edge.to,
  to: edge.from,
  type: edge.type,
  edge_id: edge.edge_id
}));

const actualInverse = inverseEdges.map((edge) => ({
  from: edge.from,
  to: edge.to,
  type: edge.type,
  edge_id: edge.edge_id
}));

const normalizeRelations = (relations) =>
  relations
    .map((relation) => JSON.stringify(relation))
    .sort();

assertGraphInvariant(
  JSON.stringify(normalizeRelations(expectedInverse)) ===
  JSON.stringify(normalizeRelations(actualInverse)),
  "El grafo inverso no es la transposición exacta del grafo empírico."
);

console.log("Invariantes del grafo: 5/5 aprobadas.");

const conceptualNodes = [];
const conceptualEdges = [];

const graph = {
  schema_version: "1.1.0",
  repository: "SYSTEM_DECODE_MAGIS",
  analyzed_commit: process.env.GIT_COMMIT || "not_supplied",
  scope: SCAN_DIRS,

  scope_definition: {
    production: "Functional source files under api/, lib/ and src/, excluding tests.",
    development: "Scripts, generators and test files.",
    database_schema: "SQL migrations and database objects.",
    external_dependency: "External packages and native Node modules.",
    resource: "Frontend assets and other imported resources.",
    unclassified: "Nodes not covered by the current classification rules."
  },

  limitations: [
    "Static imports establish source-level dependencies, not runtime execution.",
    "External packages and native Node modules are classified separately from unresolved local references.",
    "Resource imports establish source-level references, not successful browser loading.",
    "SQL patterns establish declarations in migration files, not successful migration execution.",
    "RPC and table references establish literal API references, not successful database operations.",
    "HTTP and subprocess candidates require further review.",
    "AST and SQL extraction do not prove runtime behavior.",
    "The conceptual graph remains empty until supplied from an approved architecture source.",
    "No network, database or production runtime verification is performed."
  ],

  graphs: {
    conceptual: {
      directed: true,
      vertices: conceptualNodes,
      edges: conceptualEdges
    },
    empirical: {
      directed: true,
      vertices,
      edges: empiricalEdges
    },
    inverse: {
      directed: true,
      vertices,
      edges: inverseEdges
    }
  },

  reconciliation: {
    status: "awaiting_conceptual_graph",
    conceptual_only_vertices: [],
    empirical_only_vertices: [],
    conceptual_only_edges: [],
    empirical_only_edges: [],
    unverified_edges: unresolved
  },

  unresolved_modules: unresolved,
  external_dependencies: externalDependencies,
  resource_dependencies: resourceDependencies,
  relation_candidates: candidates,

  metrics: {
    vertex_count: vertices.length,
    vertex_scope_counts: scopeCounts,
    directed_edge_count: empiricalEdges.length,
    evidence_count: evidenceCount,
    multi_evidence_relation_count: multiEvidenceRelationCount,
    unresolved_module_count: unresolved.length,
    external_dependency_count: externalDependencies.length,
    resource_dependency_count: resourceDependencies.length,
    heuristic_candidate_count: candidates.length,
    database_migration_count: vertices.filter(
      (vertex) => vertex.type === "database_migration"
    ).length,
    database_object_count: vertices.filter(
      (vertex) =>
        vertex.type.startsWith("database_") &&
        vertex.type !== "database_migration"
    ).length,
    metrics_status: "structural_counts_only"
  }
};

fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
fs.writeFileSync(OUTPUT, JSON.stringify(graph, null, 2) + "\n");

console.log("Grafo topológico generado.");
console.log(`Vértices: ${vertices.length}`);
console.log(`Relaciones dirigidas únicas: ${empiricalEdges.length}`);
console.log(`Evidencias conservadas: ${evidenceCount}`);
console.log(`Relaciones con múltiples evidencias: ${multiEvidenceRelationCount}`);
console.log(`Referencias locales sin resolver: ${unresolved.length}`);
console.log(`Dependencias externas: ${externalDependencies.length}`);
console.log(`Recursos: ${resourceDependencies.length}`);
console.log(`Candidatos heurísticos: ${candidates.length}`);
console.log(`Migraciones SQL: ${graph.metrics.database_migration_count}`);
console.log(`Objetos de base de datos: ${graph.metrics.database_object_count}`);
console.log(`Salida: ${relative(OUTPUT)}`);
