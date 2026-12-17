import type { SourceLanguage } from '@/lib/analysis';

export const mapPalette = {
  typescript: '#7aa2f7',
  javascript: '#e0af68',
  rust: '#e07a5f',
  python: '#34d399',
  go: '#38bdf8',
  java: '#f87171',
  cpp: '#a78bfa',
  csharp: '#818cf8',
  php: '#c084fc',
  selected: '#f8fafc',
  folder: '#64748b',
  folderEdge: '#475569',
  importEdge: '#5ea8ff',
  reExportEdge: '#a78bfa',
} as const;

export const LANGUAGE_META: Record<
  SourceLanguage,
  { label: string; short: string; color: string }
> = {
  typescript: { label: 'TypeScript', short: 'TS', color: mapPalette.typescript },
  javascript: { label: 'JavaScript', short: 'JS', color: mapPalette.javascript },
  rust: { label: 'Rust', short: 'RS', color: mapPalette.rust },
  python: { label: 'Python', short: 'PY', color: mapPalette.python },
  go: { label: 'Go', short: 'GO', color: mapPalette.go },
  java: { label: 'Java', short: 'JAVA', color: mapPalette.java },
  cpp: { label: 'C / C++', short: 'C++', color: mapPalette.cpp },
  csharp: { label: 'C#', short: 'C#', color: mapPalette.csharp },
  php: { label: 'PHP', short: 'PHP', color: mapPalette.php },
};

export const ALL_LANGUAGES: readonly SourceLanguage[] = [
  'typescript',
  'javascript',
  'rust',
  'python',
  'go',
  'java',
  'cpp',
  'csharp',
  'php',
];

export function languageColor(language: SourceLanguage): string {
  return LANGUAGE_META[language]?.color ?? mapPalette.typescript;
}
