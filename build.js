import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'

await build({
  entryPoints: ['src/client.jsx'], bundle: true, format: 'cjs', platform: 'browser',
  target: 'es2022', external: ['react'], loader: { '.css': 'text' },
  banner: { js: `window.__ModuleLoader__.load({ id: 'dsh-favorite-artifacts', factory(require) { const module = { exports: {} };` },
  footer: { js: 'return module.exports; } });' },
  minify: true, outfile: 'client.js',
})
const notices = await Promise.all(['marked', 'fflate', 'parse5', 'entities'].map(async name =>
  `## ${name}\n\n${await readFile(`node_modules/${name}/LICENSE`, 'utf8')}`))
await writeFile('THIRD_PARTY.md', notices.join('\n'))
