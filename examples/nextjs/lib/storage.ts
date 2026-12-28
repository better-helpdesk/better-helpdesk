import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { StorageAdapter } from 'better-helpdesk';

/**
 * A folder standing in for a bucket while you develop, with `/api/uploads/`
 * answering its signed URLs. For a real bucket, see `examples/adapters`.
 */
export const fileFor = (key: string) =>
  join(/* turbopackIgnore: true */ process.cwd(), '.uploads', key);

// next dev loads this module once per route; both have to sign alike.
const cache = globalThis as typeof globalThis & { demoStorageSecret?: Buffer };
cache.demoStorageSecret ??= randomBytes(32);
const secret = cache.demoStorageSecret;

type Fields = Record<string, string>;

const signatureOf = (method: string, fields: Fields) =>
  createHmac('sha256', secret)
    .update(JSON.stringify([method, Object.entries(fields).sort()]))
    .digest('hex');

const sign = (method: string, values: Fields): Fields => {
  const fields = { ...values, expires: String(Date.now() + 300_000) };
  return { ...fields, signature: signatureOf(method, fields) };
};

/** The fields of a URL this server signed for `method`, or null. */
export function verify(method: string, signed: Fields): Fields | null {
  const { signature = '', ...fields } = signed;
  const expected = Buffer.from(signatureOf(method, fields));
  const given = Buffer.from(signature);
  return given.length === expected.length &&
    timingSafeEqual(given, expected) &&
    Number(fields.expires) > Date.now()
    ? fields
    : null;
}

export const storage: StorageAdapter = {
  presignUpload: async (key, { contentType, maxBytes }) => ({
    url: '/api/uploads/',
    fields: sign('POST', { key, type: contentType, max: String(maxBytes) }),
  }),
  presignDownload: async (key, filename, { contentType, inline }) =>
    `/api/uploads/?${new URLSearchParams(sign('GET', { key, filename, ...(inline && { type: contentType }) }))}`,
  async put(key, body) {
    await mkdir(dirname(fileFor(key)), { recursive: true });
    // Never over an existing file, so a signed upload cannot replace one already sent.
    await writeFile(fileFor(key), body, { flag: 'wx' });
  },
  exists: key =>
    access(fileFor(key)).then(
      () => true,
      () => false
    ),
  delete: key => rm(fileFor(key), { force: true }),
};
