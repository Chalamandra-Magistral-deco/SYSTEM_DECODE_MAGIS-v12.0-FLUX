import fs from "node:fs";
import { describe, expect, test } from "vitest";

const graphPath = new URL(
  "../docs/architecture/GRAFO_TOPOLOGICO.json",
  import.meta.url
);

const graph = JSON.parse(fs.readFileSync(graphPath, "utf8"));

const empirical = graph.graphs.empirical;
const inverse = graph.graphs.inverse;

describe("Topological graph integrity", () => {
  test("contains the expected graph structures", () => {
    expect(graph.graphs).toHaveProperty("conceptual");
    expect(empirical.directed).toBe(true);
    expect(inverse.directed).toBe(true);
    expect(Array.isArray(empirical.vertices)).toBe(true);
    expect(Array.isArray(empirical.edges)).toBe(true);
    expect(Array.isArray(inverse.vertices)).toBe(true);
    expect(Array.isArray(inverse.edges)).toBe(true);
  });

  test("has unique vertex identifiers", () => {
    const ids = empirical.vertices.map(vertex => vertex.id);

    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("has unique and deterministic edge identifiers", () => {
    const ids = empirical.edges.map(edge => edge.edge_id);

    expect(new Set(ids).size).toBe(ids.length);

    for (const edge of empirical.edges) {
      expect(edge.edge_id).toBe(
        `edge:${JSON.stringify([edge.from, edge.to, edge.type])}`
      );
    }
  });

  test("all directed edges reference existing vertices", () => {
    const vertexIds = new Set(
      empirical.vertices.map(vertex => vertex.id)
    );

    for (const edge of empirical.edges) {
      expect(vertexIds.has(edge.from)).toBe(true);
      expect(vertexIds.has(edge.to)).toBe(true);
    }
  });

  test("preserves complete evidence and consistent metrics", () => {
    const evidenceCount = empirical.edges.reduce(
      (total, edge) => total + edge.evidence.length,
      0
    );

    const multiEvidenceCount = empirical.edges.filter(
      edge => edge.evidence.length > 1
    ).length;

    expect(empirical.edges.every(
      edge => Array.isArray(edge.evidence) && edge.evidence.length > 0
    )).toBe(true);

    for (const edge of empirical.edges) {
      for (const evidence of edge.evidence) {
        expect(evidence.source_file).toEqual(expect.any(String));
        expect(Number.isInteger(evidence.source_line)).toBe(true);
        expect(evidence.detection_method).toEqual(expect.any(String));
        expect(evidence.verification_status).toEqual(expect.any(String));
      }
    }

    expect(graph.metrics.vertex_count).toBe(empirical.vertices.length);
    expect(graph.metrics.directed_edge_count).toBe(empirical.edges.length);
    expect(graph.metrics.evidence_count).toBe(evidenceCount);
    expect(graph.metrics.multi_evidence_relation_count)
      .toBe(multiEvidenceCount);
  });

  test("inverse graph is the exact edge transposition", () => {
    const expected = empirical.edges.map(edge => ({
      from: edge.to,
      to: edge.from,
      type: edge.type,
      edge_id: edge.edge_id
    }));

    const actual = inverse.edges.map(edge => ({
      from: edge.from,
      to: edge.to,
      type: edge.type,
      edge_id: edge.edge_id
    }));

    const normalize = relations =>
      relations.map(relation => JSON.stringify(relation)).sort();

    expect(normalize(actual)).toEqual(normalize(expected));
    expect(inverse.edges).toHaveLength(empirical.edges.length);
  });

  test("inverse graph preserves evidence and original direction", () => {
    const originalById = new Map(
      empirical.edges.map(edge => [edge.edge_id, edge])
    );

    expect(inverse.vertices.map(vertex => vertex.id).sort())
      .toEqual(empirical.vertices.map(vertex => vertex.id).sort());

    for (const reversed of inverse.edges) {
      const original = originalById.get(reversed.edge_id);

      expect(original).toBeDefined();
      expect(reversed.evidence).toEqual(original.evidence);
      expect(reversed.original_direction)
        .toBe(`${original.from} -> ${original.to}`);
    }
  });

  test("classifies every vertex by architectural scope", () => {
    const allowedScopes = new Set([
      "production",
      "development",
      "database_schema",
      "external_dependency",
      "resource",
      "unclassified"
    ]);

    for (const vertex of empirical.vertices) {
      expect(allowedScopes.has(vertex.architectural_scope)).toBe(true);
    }

    const productionFiles = empirical.vertices.filter(
      vertex => vertex.type === "source_file" &&
        vertex.architectural_scope === "production"
    );

    expect(productionFiles.length).toBeGreaterThan(0);

    for (const vertex of productionFiles) {
      expect(
        vertex.id.startsWith("api/") ||
        vertex.id.startsWith("lib/") ||
        vertex.id.startsWith("src/")
      ).toBe(true);

      expect(/\.(test|spec)\.[^.]+$/.test(vertex.id)).toBe(false);
    }
  });

  test("scope metrics match the classified vertices", () => {
    const counts = {};

    for (const vertex of empirical.vertices) {
      const scope = vertex.architectural_scope;
      counts[scope] = (counts[scope] ?? 0) + 1;
    }

    expect(graph.metrics.vertex_scope_counts).toEqual(counts);

    const total = Object.values(
      graph.metrics.vertex_scope_counts
    ).reduce((sum, count) => sum + count, 0);

    expect(total).toBe(empirical.vertices.length);
  });

  test("database object count excludes migrations", () => {
    const migrations = empirical.vertices.filter(
      vertex => vertex.type === "database_migration"
    );

    const databaseObjects = empirical.vertices.filter(
      vertex =>
        vertex.type.startsWith("database_") &&
        vertex.type !== "database_migration"
    );

    expect(graph.metrics.database_migration_count)
      .toBe(migrations.length);

    expect(graph.metrics.database_object_count)
      .toBe(databaseObjects.length);

    expect(migrations.length).toBeGreaterThan(0);
    expect(databaseObjects.length).toBeGreaterThan(0);
  });

});
