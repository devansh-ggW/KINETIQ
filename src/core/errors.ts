export type ErrorCode = 'invalid_input' | 'not_found' | 'conflict' | 'timeout' | 'config';

/** An expected failure whose message is safe to show to a client. */
export class KinetiqError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'KinetiqError';
    this.code = code;
  }
}
