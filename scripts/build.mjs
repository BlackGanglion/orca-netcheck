import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const DIST = join(ROOT, 'dist')

function loadEsbuild() {
  const candidates = [
    join(ROOT, 'node_modules', 'esbuild'),
    process.env.ORCA_NODE_MODULES ? join(process.env.ORCA_NODE_MODULES, 'esbuild') : null
  ].filter(Boolean)
  const require = createRequire(import.meta.url)
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return require(candidate)
    }
  }
  return require('esbuild')
}

async function build() {
  const esbuild = loadEsbuild()
  rmSync(DIST, { recursive: true, force: true })
  mkdirSync(DIST, { recursive: true })

  await Promise.all([
    esbuild.build({
      entryPoints: [join(ROOT, 'src', 'worker', 'main.ts')],
      outfile: join(DIST, 'worker.mjs'),
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      sourcemap: false,
      minify: false,
      legalComments: 'none'
    }),
    esbuild.build({
      entryPoints: [join(ROOT, 'src', 'ui', 'main.ts')],
      outfile: join(DIST, 'panel.js'),
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      sourcemap: false,
      minify: false,
      legalComments: 'none'
    })
  ])

  cpSync(join(ROOT, 'panel', 'index.html'), join(DIST, 'panel.html'))
  cpSync(join(ROOT, 'panel', 'styles.css'), join(DIST, 'panel.css'))

  console.log('Built dist/worker.mjs, dist/panel.js, dist/panel.html, dist/panel.css')
}

build().catch((error) => {
  console.error(error)
  process.exit(1)
})
