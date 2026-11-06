/** Regla de negocio incumplida; el mensaje se muestra tal cual al usuario. */
export class DomainError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(code: string, message: string, status = 409, details?: unknown) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} no existe`, 404);
export const invalid = (code: string, message: string): DomainError => new DomainError(code, message, 422);
