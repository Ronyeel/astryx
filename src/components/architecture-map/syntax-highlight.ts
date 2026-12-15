const TOKEN_CLASSES = [
  'code-token-plain',
  'code-token-keyword',
  'code-token-string',
  'code-token-comment',
  'code-token-number',
  'code-token-type',
  'code-token-function',
  'code-token-constant',
  'code-token-operator',
] as const;

export function tokenClassName(kindCode: number): string {
  return TOKEN_CLASSES[kindCode] ?? 'code-token-plain';
}
