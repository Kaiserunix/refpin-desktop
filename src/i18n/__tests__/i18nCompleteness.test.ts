import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { en } from '../locales/en';
import { zh } from '../locales/zh';
import type { MessageKey } from '../types';

const allSourceRaw = import.meta.glob<string>(
  ['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}', '!/src/**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

function parseSourceFile(virtualPath: string, content: string): ts.SourceFile {
  const scriptKind = virtualPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(virtualPath, content, ts.ScriptTarget.Latest, true, scriptKind);
}

describe('i18n completeness and AGENTS.md architectural compliance', () => {
  it('enforces 100% key and interpolation-placeholder parity between en.ts and zh.ts', () => {
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zh).sort();

    const missingInZh = enKeys.filter((k) => !(k in zh));
    const missingInEn = zhKeys.filter((k) => !(k in en));
    expect(missingInZh, 'Keys present in en.ts but missing in zh.ts').toEqual([]);
    expect(missingInEn, 'Keys present in zh.ts but missing in en.ts').toEqual([]);

    const placeholders = (value: string) => (value.match(/\{[A-Za-z0-9_]+\}/g) ?? []).sort();
    const emptyErrors: string[] = [];
    const placeholderMismatches: Array<{ key: string; en: string[]; zh: string[] }> = [];

    for (const key of enKeys as MessageKey[]) {
      const enVal = en[key];
      const zhVal = zh[key];
      if (!enVal || !enVal.trim()) emptyErrors.push(`en:${key}`);
      if (!zhVal || !zhVal.trim()) emptyErrors.push(`zh:${key}`);

      const enTokens = placeholders(enVal);
      const zhTokens = placeholders(zhVal);
      if (enTokens.join(',') !== zhTokens.join(',')) {
        placeholderMismatches.push({ key, en: enTokens, zh: zhTokens });
      }
    }

    expect(emptyErrors, 'Empty translation values found').toEqual([]);
    expect(placeholderMismatches, 'Interpolation placeholder mismatches between en and zh').toEqual([]);
  });

  it('forbids React components in src/features/ and src/App.tsx from importing static t from src/i18n/core (AGENTS.md Rule #4)', () => {
    const componentEntries = Object.entries(allSourceRaw).filter(
      ([filePath]) => filePath === '/src/App.tsx' || (filePath.startsWith('/src/features/') && filePath.endsWith('.tsx')),
    );

    expect(componentEntries.length, 'Expected React components under src/features/ and src/App.tsx').toBeGreaterThan(5);

    const violations: string[] = [];

    for (const [virtualPath, content] of componentEntries) {
      const sf = parseSourceFile(virtualPath, content);
      const rel = virtualPath.replace(/^\/src\//, '');

      sf.forEachChild((node) => {
        if (!ts.isImportDeclaration(node)) return;
        if (!ts.isStringLiteral(node.moduleSpecifier)) return;
        const spec = node.moduleSpecifier.text;
        const isI18nModule =
          /(?:^|\/)i18n(?:\/(?:core|index))?$/.test(spec) || /\/i18n\/core(?:\.ts)?$/.test(spec);
        if (!isI18nModule) return;

        const namedBindings = node.importClause?.namedBindings;
        if (!namedBindings) return;

        if (ts.isNamedImports(namedBindings)) {
          for (const el of namedBindings.elements) {
            const importedName = el.propertyName ? el.propertyName.text : el.name.text;
            if (importedName === 't' || /\/i18n\/core(?:\.ts)?$/.test(spec)) {
              violations.push(`${rel}: imports "${importedName}" from "${spec}" (use useI18n() instead)`);
            }
          }
        } else if (ts.isNamespaceImport(namedBindings) && /\/i18n\/core(?:\.ts)?$/.test(spec)) {
          violations.push(`${rel}: namespace-imports "${spec}" (use useI18n() instead)`);
        }
      });
    }

    expect(
      violations,
      'React components must call useI18n() instead of importing static t from src/i18n/core',
    ).toEqual([]);
  });

  it('forbids dangerouslySetInnerHTML anywhere in src/ (AGENTS.md Rule #5)', () => {
    const sourceEntries = Object.entries(allSourceRaw);
    expect(sourceEntries.length).toBeGreaterThan(20);

    const violations: string[] = [];

    for (const [virtualPath, content] of sourceEntries) {
      const sf = parseSourceFile(virtualPath, content);
      const rel = virtualPath.replace(/^\/src\//, '');

      const visit = (node: ts.Node) => {
        if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'dangerouslySetInnerHTML') {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${rel}:${line + 1} uses JSX dangerouslySetInnerHTML`);
        } else if (
          ts.isPropertyAssignment(node) &&
          node.name.getText(sf).replace(/['"]/g, '') === 'dangerouslySetInnerHTML'
        ) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${rel}:${line + 1} sets dangerouslySetInnerHTML property`);
        } else if (ts.isIdentifier(node) && node.text === 'dangerouslySetInnerHTML') {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${rel}:${line + 1} references dangerouslySetInnerHTML`);
        }
        ts.forEachChild(node, visit);
      };

      visit(sf);
    }

    expect(
      violations,
      'Never render untrusted HTML with dangerouslySetInnerHTML (AGENTS.md Rule #5)',
    ).toEqual([]);
  });
});
