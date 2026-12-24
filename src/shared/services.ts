export type ServiceTargetId = 'github' | 'openai' | 'anthropic' | 'gemini'

export type ServiceTargetMeta = {
  readonly id: ServiceTargetId
  readonly name: string
  readonly host: string
  readonly url: string
  readonly path: string
  readonly port: number
}

export const FIXED_SERVICE_TARGETS: readonly ServiceTargetMeta[] = [
  {
    id: 'github',
    name: 'GitHub',
    host: 'api.github.com',
    url: 'https://api.github.com/',
    path: '/',
    port: 443
  },
  {
    id: 'openai',
    name: 'OpenAI',
    host: 'api.openai.com',
    url: 'https://api.openai.com/v1/models',
    path: '/v1/models',
    port: 443
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    host: 'api.anthropic.com',
    url: 'https://api.anthropic.com/v1/models',
    path: '/v1/models',
    port: 443
  },
  {
    id: 'gemini',
    name: 'Gemini',
    host: 'generativelanguage.googleapis.com',
    url: 'https://generativelanguage.googleapis.com/v1beta/models',
    path: '/v1beta/models',
    port: 443
  }
] as const

export const FIXED_SERVICE_MAP: Readonly<Record<ServiceTargetId, ServiceTargetMeta>> = {
  github: FIXED_SERVICE_TARGETS[0]!,
  openai: FIXED_SERVICE_TARGETS[1]!,
  anthropic: FIXED_SERVICE_TARGETS[2]!,
  gemini: FIXED_SERVICE_TARGETS[3]!
}

export function isServiceTargetId(value: unknown): value is ServiceTargetId {
  return value === 'github' || value === 'openai' || value === 'anthropic' || value === 'gemini'
}
