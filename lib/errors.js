export class DumateError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'DumateError'
    this.status = options.status ?? 0
    this.auth = options.auth === true
    this.timeout = options.timeout === true
    this.transport = options.transport === true
    this.upstreamCode = options.upstreamCode
  }
}

export function mapToLlmError(error, LlmError) {
  if (error instanceof LlmError) return error
  const message = error?.message || 'DuMate 请求失败'
  if (error?.unsupported) return new LlmError(message, 'UNSUPPORTED_CONTENT')
  if (error?.auth || error?.status === 401) return new LlmError(message, 'AUTH')
  if (error?.status === 429) return new LlmError(message, 'RATE_LIMIT')
  if (error?.status === 402) return new LlmError(message, 'QUOTA')
  if (error?.timeout) return new LlmError(message, 'TIMEOUT')
  if (error?.transport) return new LlmError(message, 'TRANSPORT')
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599) {
    return new LlmError(message, `HTTP_${error.status}`)
  }
  return new LlmError(message, 'SERVER')
}
