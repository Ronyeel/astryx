import { describe, expect, it } from 'vitest';
import type { AnalysisGraphEdge, AnalysisGraphNode } from '@/lib/analysis';
import { computeBlastRadius, computeRefactorImpact, groupFiles } from '../graph-model';

function makeNode(
  relativePath: string,
  inDegree = 0,
  outDegree = 0,
  language: AnalysisGraphNode['language'] = 'typescript',
): AnalysisGraphNode {
  return {
    relativePath,
    language,
    sizeBytes: 1024,
    inDegree,
    outDegree,
  };
}

function makeEdge(fromPath: string, toPath: string, reExport = false): AnalysisGraphEdge {
  return {
    fromPath,
    toPath,
    source: `./${toPath}`,
    line: 1,
    reExport,
  };
}

describe('graph-model blast radius & refactor impact', () => {
  it('computes direct, transitive, cycle peers, and entry points accurately', () => {
    const nodes: AnalysisGraphNode[] = [
      makeNode('src/main.ts', 0, 1),
      makeNode('src/features/auth.ts', 1, 2),
      makeNode('src/lib/db.ts', 2, 1),
      makeNode('src/lib/cache.ts', 1, 1),
      makeNode('src/leaf.ts', 0, 0),
    ];
    // main -> auth -> db <-> cache (cycle between db and cache)
    const edges: AnalysisGraphEdge[] = [
      makeEdge('src/main.ts', 'src/features/auth.ts'),
      makeEdge('src/features/auth.ts', 'src/lib/db.ts'),
      makeEdge('src/lib/db.ts', 'src/lib/cache.ts'),
      makeEdge('src/lib/cache.ts', 'src/lib/db.ts'),
    ];

    const blast = computeBlastRadius('src/lib/db.ts', edges, 4);
    expect(blast.upstream.get('src/features/auth.ts')).toBe(1);
    expect(blast.upstream.get('src/lib/cache.ts')).toBe(1);
    expect(blast.upstream.get('src/main.ts')).toBe(2);
    expect(blast.downstream.get('src/lib/cache.ts')).toBe(1);
    expect(blast.upstream.has('src/leaf.ts')).toBe(false);
    expect(blast.directUpstreamCount).toBe(2);
    expect(blast.transitiveUpstreamCount).toBe(1);

    const report = computeRefactorImpact('src/lib/db.ts', nodes, edges, nodes.length, 4);
    expect(report.directCount).toBe(2);
    expect(report.transitiveCount).toBe(1);
    expect(report.totalAffected).toBe(3);
    expect(report.cyclePeers).toEqual(['src/lib/cache.ts']);
    expect(report.entryPoints).toEqual(['src/main.ts']);
    expect(report.riskScore).toBeGreaterThan(0);
    expect(report.checklist.some((item) => item.includes('circular dependency'))).toBe(true);
  });

  it('marks isolated leaf files as low risk with zero affected files', () => {
    const nodes = [makeNode('src/leaf.ts', 0, 0), makeNode('src/other.ts', 0, 0)];
    const report = computeRefactorImpact('src/leaf.ts', nodes, [], nodes.length, 4);
    expect(report.totalAffected).toBe(0);
    expect(report.riskScore).toBe(0);
    expect(report.riskLevel).toBe('low');
    expect(report.checklist[0]).toContain('Isolated leaf file');
  });

  it('groups files by parent folder deterministically', () => {
    const groups = groupFiles([
      { relativePath: 'src/b.ts', language: 'typescript', sizeBytes: 10, parseEligible: true },
      { relativePath: 'src/a.ts', language: 'typescript', sizeBytes: 10, parseEligible: true },
      { relativePath: 'README.ts', language: 'typescript', sizeBytes: 10, parseEligible: true },
    ]);
    expect(groups.map((g) => g.name)).toEqual(['README.ts', 'src']);
    expect(groups[1].files.map((f) => f.relativePath)).toEqual(['src/a.ts', 'src/b.ts']);
  });
});
