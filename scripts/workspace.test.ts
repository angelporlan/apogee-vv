import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('workspace engineering baseline', () => {
  it('uses shared strict checks for ESM packages', () => {
    const { compilerOptions } = JSON.parse(readFileSync('tsconfig.base.json', 'utf8'))
    expect(compilerOptions).toMatchObject({
      strict: true,
      noUncheckedIndexedAccess: true,
      module: 'NodeNext',
      verbatimModuleSyntax: true,
    })
  })

  it('keeps publication artifacts separate from generated capture data and local settings', () => {
    for (const file of ['.gitignore', '.dockerignore']) {
      const patterns = readFileSync(file, 'utf8')
      expect(patterns).toContain('scripts/samples')
      expect(patterns).toContain('.env')
    }
  })
})
