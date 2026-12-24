import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const DIST_DIR = join(ROOT, 'dist')
const OUT_DIR = join(ROOT, 'dist-packages')

const manifest = JSON.parse(readFileSync(join(ROOT, 'orca-plugin.json'), 'utf8'))
const version = manifest.version || '0.1.0'
const pkgName = `orca-netcheck-${version}`
const stageRoot = join(OUT_DIR, '.stage')
const stageDir = join(stageRoot, pkgName)

const requiredDistFiles = ['worker.mjs', 'panel.js', 'panel.html', 'panel.css']
for (const file of requiredDistFiles) {
  if (!existsSync(join(DIST_DIR, file))) {
    throw new Error(`Missing built artifact dist/${file}. Run "npm run build" first.`)
  }
}

rmSync(stageRoot, { recursive: true, force: true })
mkdirSync(stageDir, { recursive: true })
mkdirSync(OUT_DIR, { recursive: true })

for (const file of ['orca-plugin.json', 'LICENSE', 'README.md']) {
  if (existsSync(join(ROOT, file))) {
    cpSync(join(ROOT, file), join(stageDir, file))
  }
}
cpSync(DIST_DIR, join(stageDir, 'dist'), { recursive: true })

const tarPath = join(OUT_DIR, `${pkgName}.tar.gz`)
const zipPath = join(OUT_DIR, `${pkgName}.zip`)
rmSync(tarPath, { force: true })
rmSync(zipPath, { force: true })

execFileSync('tar', ['-czf', tarPath, '-C', stageRoot, pkgName])
execFileSync('zip', ['-qr', zipPath, pkgName], { cwd: stageRoot })

function sha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

const checksumLines = [
  `${sha256(tarPath)}  ${pkgName}.tar.gz`,
  `${sha256(zipPath)}  ${pkgName}.zip`
]
writeFileSync(join(OUT_DIR, 'SHA256SUMS.txt'), `${checksumLines.join('\n')}\n`)
rmSync(stageRoot, { recursive: true, force: true })

console.log(`Packaged:\n- ${tarPath}\n- ${zipPath}\n- ${join(OUT_DIR, 'SHA256SUMS.txt')}`)
