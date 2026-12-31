import { createHash, timingSafeEqual } from 'node:crypto';

/** The HTTP layer depends on this small seam, so OAuth/JWT verification can be added later. */
export interface AccessTokenVerifier {
  verifyAuthorization(header: string | undefined): boolean;
}

/** Local bearer-token verifier. Only a fixed-size digest is retained in memory. */
export class StaticBearerTokenVerifier implements AccessTokenVerifier {
  readonly #expectedDigest: Buffer;

  constructor(token: string) {
    if (token.length < 32) {
      throw new Error('Access token must contain at least 32 characters');
    }
    this.#expectedDigest = createHash('sha256').update(token, 'utf8').digest();
  }

  verifyAuthorization(header: string | undefined): boolean {
    if (!header || header.length > 4096) return false;
    const match = /^Bearer ([^\s,]+)$/i.exec(header);
    if (!match) return false;
    const candidateDigest = createHash('sha256').update(match[1]!, 'utf8').digest();
    return timingSafeEqual(this.#expectedDigest, candidateDigest);
  }
}
