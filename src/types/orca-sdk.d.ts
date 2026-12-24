declare module 'orca' {
  export type JsonValue =
    | string
    | number
    | boolean
    | null
    | JsonValue[]
    | { [key: string]: JsonValue }

  export type Disposable = { dispose(): void }

  // Declaration-merging contract extended in src/shared/protocol.ts
  export interface PluginRequests {}
  export interface PluginPanelEvents {}

  export type PluginRequestInput<K extends keyof PluginRequests> = PluginRequests[K] extends {
    input: infer I
  }
    ? I
    : undefined

  export type PluginRequestOutput<K extends keyof PluginRequests> = PluginRequests[K] extends {
    output: infer O
  }
    ? O
    : null

  export type PluginRequestOptions = { signal?: AbortSignal; timeoutMs?: number }

  export type PluginRequestArgs<K extends keyof PluginRequests> =
    undefined extends PluginRequestInput<K>
      ? [input?: PluginRequestInput<K>, options?: PluginRequestOptions]
      : [input: PluginRequestInput<K>, options?: PluginRequestOptions]

  export type Undeclared<N extends string, Declared> = N extends keyof Declared ? never : N

  export type PluginBridgeApi = {
    request<K extends keyof PluginRequests>(
      name: K,
      ...args: PluginRequestArgs<K>
    ): Promise<PluginRequestOutput<K>>
    request<N extends string>(
      name: Undeclared<N, PluginRequests>,
      input?: JsonValue,
      options?: PluginRequestOptions
    ): Promise<JsonValue>
    on<K extends keyof PluginPanelEvents>(
      event: K,
      handler: (payload: PluginPanelEvents[K]) => void
    ): Disposable
    on<N extends string>(
      event: Undeclared<N, PluginPanelEvents>,
      handler: (payload: JsonValue) => void
    ): Disposable
  }

  export type DataChange = { key: string }

  export type StorageApi = {
    get(key: string): Promise<JsonValue | null>
    set(key: string, value: JsonValue): Promise<void>
    delete(key: string): Promise<void>
    keys(): Promise<string[]>
    onDidChange(listener: (change: DataChange) => void): Disposable
  }

  export type SettingsApi = {
    get(): Promise<Record<string, JsonValue>>
    get(key: string): Promise<JsonValue | undefined>
    set(key: string, value: JsonValue): Promise<void>
    onDidChange(listener: (change: DataChange) => void): Disposable
  }
}

declare module 'orca/host' {
  export type {
    DataChange,
    Disposable,
    JsonValue,
    PluginBridgeApi,
    PluginPanelEvents,
    PluginRequestArgs,
    PluginRequestInput,
    PluginRequestOptions,
    PluginRequestOutput,
    PluginRequests,
    SettingsApi,
    StorageApi,
    Undeclared
  } from 'orca'

  export type HostApiVersion = { readonly major: number; readonly minor: number }

  export type HostErrorCode =
    | 'invalid_request'
    | 'invalid_params'
    | 'unknown_method'
    | 'capability_denied'
    | 'consent_required'
    | 'not_permitted'
    | 'rate_limited'
    | 'unavailable'
    | 'action_failed'
    | 'cancelled'
    | 'timeout'
    | 'conflict'
    | 'too_large'

  export type HostCallError = Error & {
    code: HostErrorCode
    retryable: boolean
    retryAfterMs?: number
  }

  export type HostCallOptions = { signal?: AbortSignal }
  export type HostSurface = 'worker' | 'panel' | 'editor'

  export type HostMethods = {
    'workspace.list': {
      params: { includeStatus?: boolean } | undefined
      result: {
        workspaces: {
          id: string
          kind: 'worktree' | 'folder'
          name: string
          project?: string | null
          projectId?: string | null
          path: string
          branch: string | null
          hostId: string | null
        }[]
        truncated: boolean
      }
      surfaces: 'worker'
    }
    'project.list': {
      params: Record<string, never> | undefined
      result: {
        projects: {
          id: string
          name: string
          kind: 'git' | 'folder'
          hostId: string | null
          path: string
          hidden?: boolean
        }[]
        truncated: boolean
      }
      surfaces: 'worker'
    }
  }

  export type HostMethodName = keyof HostMethods
  export type HostMethodFor<S extends HostSurface> = {
    [M in HostMethodName]: S extends HostMethods[M]['surfaces'] ? M : never
  }[HostMethodName]

  export type HostApi<S extends HostSurface> = {
    call<M extends HostMethodFor<S>>(
      method: M,
      params?: HostMethods[M]['params'],
      options?: HostCallOptions
    ): Promise<HostMethods[M]['result']>
    has(method: string): boolean
  }
}

declare module 'orca/worker' {
  import type {
    Disposable,
    HostApi,
    HostApiVersion,
    JsonValue,
    PluginPanelEvents,
    PluginRequestInput,
    PluginRequestOutput,
    PluginRequests,
    SettingsApi,
    StorageApi,
    Undeclared
  } from 'orca/host'

  export type PanelCaller = { id: string; surface: 'panel' | 'editor'; contributionId: string }
  export type PanelRequestContext = { panel: PanelCaller; signal: AbortSignal }

  export type PanelsApi = {
    handle<K extends keyof PluginRequests>(
      name: K,
      handler: (
        input: PluginRequestInput<K>,
        context: PanelRequestContext
      ) => PluginRequestOutput<K> | Promise<PluginRequestOutput<K>>
    ): Disposable
    handle<N extends string>(
      name: Undeclared<N, PluginRequests>,
      handler: (input: JsonValue | undefined, context: PanelRequestContext) => unknown
    ): Disposable
    post<K extends keyof PluginPanelEvents>(
      event: K,
      payload: PluginPanelEvents[K],
      options?: { panel?: string }
    ): void
    post<N extends string>(
      event: Undeclared<N, PluginPanelEvents>,
      payload?: JsonValue,
      options?: { panel?: string }
    ): void
  }

  export type OrcaWorkerApi = {
    readonly api: HostApiVersion
    readonly host: HostApi<'worker'>
    readonly panels: PanelsApi
    readonly storage: StorageApi
    readonly settings: SettingsApi
    readonly grantedCapabilities: readonly string[]
    log(message: string): void
  }
}

declare module 'orca/frame' {
  import type {
    Disposable,
    HostApi,
    HostApiVersion,
    PluginBridgeApi,
    SettingsApi,
    StorageApi
  } from 'orca/host'

  export type FrameTheme = { colorScheme: 'light' | 'dark' }

  export type OrcaFrameApi = {
    readonly api: HostApiVersion
    readonly host: HostApi<'panel' | 'editor'>
    readonly locale?: string
    readonly plugin: PluginBridgeApi
    readonly storage: StorageApi
    readonly settings: SettingsApi
    on(event: 'theme', handler: (payload: FrameTheme) => void): Disposable
  }

  global {
    var orca: OrcaFrameApi | undefined
  }
}
