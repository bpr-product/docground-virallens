export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public retryable = false) {
    super(message); this.name = 'AppError';
  }
}
export const notFound = () => new AppError(404, 'NOT_FOUND', 'This resource is unavailable.');
export const conflict = (message: string) => new AppError(409, 'STATE_CHANGED', message, true);
export const invalid = (message: string, code = 'INVALID_DOCUMENT') => new AppError(422, code, message);
export function problem(error: AppError, requestId: string) {
  return {type: `urn:docground:error:${error.code.toLowerCase()}`, title: error.code.replaceAll('_',' '), status: error.status, code: error.code, detail: error.message, requestId, retryable: error.retryable};
}
