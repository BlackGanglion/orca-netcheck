import type { ServiceTargetId } from '../shared/services'
import type { MachineIconKind } from '../shared/types'

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const GLYPHS = {
  wifi: 'M2 8q10-9 20 0M5 12q7-6 14 0M9 16q3-3 6 0M12 20h.1',
  mac: 'M4 17V5h16v12M2 18h20l-2 2H4z',
  box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
  desk: 'M3 4h18v13H3zM8 21h8m-4-4v4',
  server: 'M3 4h18v6H3zM3 14h18v6H3zM7 7h1m-1 10h1',
  right: 'M9 5l7 7-7 7',
  again: 'M20 10A8 8 0 1 0 19 17M20 4v6h-6',
  ok: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M7 12l3 3 7-7',
  warn: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 7v6m0 4h.01',
  unknown: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M8 12h8',
  offline: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M15 9l-6 6M9 9l6 6',
  unsupported: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M5 5l14 14',
  terminal: 'M4 17l6-5-6-5M12 19h8',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z'
} as const

export type GlyphName = keyof typeof GLYPHS

export function renderIcon(name: GlyphName, extraClass = ''): string {
  const cls = extraClass ? ` class="${extraClass}"` : ''
  return `<svg${cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${GLYPHS[name]}"/></svg>`
}

export function renderDeviceIcon(icon: MachineIconKind): string {
  return renderIcon(icon)
}

const SERVICE_LOGOS: Record<ServiceTargetId, { className: string; inner: string }> = {
  github: {
    className: 'logo-github',
    inner:
      '<path fill="#252831" d="M12 1a11 11 0 0 0-3.5 21.4v-3c-3.3.8-4-1.4-4-1.4-.6-1.4-1.4-1.7-1.4-1.7 1.6-.6 2.5 1.1 2.5 1.1.9 1.4 2.4.8 3 .5.1-.6.4-1.1.8-1.4-3.6-.5-6.1-2.1-6.1-6.1 0-1.3.5-2.4 1.4-3.3-.2-.9-.2-2 .2-3.1 1.5 0 3.3 1.1 3.7 1.4a13 13 0 0 1 6.8 0C16 5 17.8 4 19.1 4c.5 1.1.5 2.2.2 3.1.9.9 1.4 2 1.4 3.3 0 4-2.5 5.6-6.1 6.1.5.4.9 1.2.9 2.1v3.8A11 11 0 0 0 12 1"/>'
  },
  openai: {
    className: 'logo-openai',
    inner: Array.from(
      { length: 6 },
      (_, idx) =>
        `<path transform="rotate(${60 * idx} 12 12)" d="M8 14V6a5 5 0 0 1 9-2" fill="none" stroke="#20252b" stroke-width="1.7"/>`
    ).join('')
  },
  anthropic: {
    className: 'logo-anthropic',
    inner:
      '<rect x="1" y="1" width="22" height="22" rx="6" fill="#f6e3d8"/><path d="M4 17 8.5 7h2L15 17h-2.5l-.8-2H7.4l-.8 2zm4.2-4h2.7L9.5 9.5zM13 7h2.5L20 17h-2.5z" fill="#944221" fill-rule="evenodd"/>'
  },
  gemini: {
    className: 'logo-gemini',
    inner: '<path d="M12 1Q13 11 23 12Q13 13 12 23Q11 13 1 12Q11 11 12 1" fill="#5285ef"/>'
  }
}

export function renderServiceLogo(id: ServiceTargetId): string {
  const logo = SERVICE_LOGOS[id]
  return `<svg aria-hidden="true" class="${logo.className}" viewBox="0 0 24 24">${logo.inner}</svg>`
}

const SCHEMATIC_PICS = {
  mac: '<rect x="13" y="10" width="54" height="39" rx="5" fill="#dce9ff"/><rect x="17" y="14" width="46" height="31" rx="2" fill="#f6faff" stroke="none"/><path d="M6 50h68l-4 5H10z" fill="#bfd5f7"/><path d="M30 27q10-9 20 0m-16 4q6-5 12 0m-7 5h2" stroke="#3171dc" stroke-width="2.8"/>',
  host: '<path d="M14 23L27 9h28l11 14v28H14z" fill="#e0ebfc"/><rect x="14" y="21" width="52" height="34" rx="5" fill="#f1f6ff"/><path d="M14 38h52M23 30h15m-15 16h15"/><g fill="#42b68b" stroke="none"><circle cx="56" cy="30" r="3"/><circle cx="56" cy="46" r="3"/></g>',
  cloud:
    '<path d="M23 51C5 51 4 27 21 26c3-22 34-22 38 1 17 1 17 24-1 24z" fill="#e5efff"/><path d="M28 34h1m10 0h1m10 0h1" stroke="#628bd0" stroke-width="4"/>'
} as const

export function renderSchematicNode(kind: keyof typeof SCHEMATIC_PICS, title: string): string {
  return `<div class="point"><svg viewBox="0 0 80 66" fill="none" stroke="#4e6c97" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><ellipse cx="40" cy="58" rx="30" ry="3.5" fill="#eef2f9" stroke="none"/>${SCHEMATIC_PICS[kind]}</svg><span>${escapeHtml(title)}</span></div>`
}

export function renderSchematicLine(
  status: 'ok' | 'warn' | 'unknown' | 'busy',
  label: string
): string {
  const iconName: GlyphName =
    status === 'busy' ? 'again' : status === 'ok' ? 'ok' : status === 'warn' ? 'warn' : 'unknown'
  const iconClass = status === 'busy' ? 'spin' : ''
  return `<div class="line ${status}">${renderIcon(iconName, iconClass)}<span>${escapeHtml(label)}</span></div>`
}
