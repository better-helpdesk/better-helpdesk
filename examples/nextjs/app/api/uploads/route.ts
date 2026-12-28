import { readFile } from 'node:fs/promises';

import { fileFor, storage, verify } from '../../../lib/storage';

/** The bucket's side of an upload: the signed fields, then the file. */
export async function POST(request: Request) {
  // Nothing signs uploads outside `next dev`, so do not read the body either.
  if (process.env.NODE_ENV === 'production') {
    return new Response('Not found', { status: 404 });
  }
  const { file, ...signed } = Object.fromEntries(await request.formData());
  const fields = verify('POST', signed as Record<string, string>);
  if (!fields?.key || !(file instanceof File)) {
    return new Response('Not a signed upload', { status: 403 });
  }
  if (file.type !== fields.type || file.size > Number(fields.max)) {
    return new Response('Not the file that was signed for', { status: 400 });
  }
  await storage.put(
    fields.key,
    new Uint8Array(await file.arrayBuffer()),
    file.type
  );
  return new Response(null, { status: 204 });
}

export async function GET(request: Request) {
  const fields = verify(
    'GET',
    Object.fromEntries(new URL(request.url).searchParams)
  );
  const body =
    fields?.key && (await readFile(fileFor(fields.key)).catch(() => null));
  if (!fields || !body) return new Response('Not found', { status: 404 });
  // Only an image is signed with a type. Anything else is a download: a
  // customer's file must never run as a page of this app.
  return new Response(new Uint8Array(body), {
    headers: {
      'content-type': fields.type ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'content-disposition': `${fields.type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fields.filename ?? '')}`,
    },
  });
}
