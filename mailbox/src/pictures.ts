import { Env } from "./types";

// Pictures go straight to R2 and never touch the Durable Object, which has a daily limit of its
// own. They arrive encrypted, and their ids are keyed hashes, so nothing here can be read.

/** 25 MiB, plus what the encryption adds. */
const MAX_PICTURE_BYTES = 25 * 1024 * 1024 + 1024;
/** R2 is free up to 10 GB and charges beyond that, so by default uploads stop before it. */
const DEFAULT_LIMIT_GB = 9;
const RECOUNT_MS = 10 * 60 * 1000;

/** What the bucket holds, all boards together. Counting costs a request per 1000 pictures. */
let usage: { bytes: number; at: number } | null = null;

async function countUsage(bucket: R2Bucket): Promise<{ bytes: number; at: number }> {
  let bytes = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ cursor });
    for (const object of page.objects) bytes += object.size;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { bytes, at: Date.now() };
}

const fail = (status: number, error: string) => Response.json({ error }, { status });

/** Handles `/mailbox/pictures` and `/mailbox/pictures/<id>` for one board. */
export async function handlePictures(request: Request, path: string, board: string, env: Env): Promise<Response> {
  const bucket = env.PICTURES;
  if (!bucket) return fail(501, "This relay has no storage for pictures");

  if (path === "/mailbox/pictures") {
    if (request.method !== "GET") return fail(405, "Method not allowed");
    const prefix = `${board}/`;
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix, cursor });
      for (const object of page.objects) ids.push(object.key.slice(prefix.length));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return Response.json({ ids });
  }

  const id = path.slice("/mailbox/pictures/".length);
  if (!/^[0-9a-f]{64}$/.test(id)) return fail(400, "Invalid picture id");
  const key = `${board}/${id}`;

  if (request.method === "GET") {
    const object = await bucket.get(key);
    if (!object) return fail(404, "No such picture");
    return new Response(object.body, {
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(object.size) },
    });
  }

  if (request.method === "PUT") {
    const size = Number(request.headers.get("Content-Length"));
    if (!request.body || !(size > 0)) return fail(411, "Missing content or its length");
    if (size > MAX_PICTURE_BYTES) return fail(413, "Picture is larger than 25 MB");

    const limit = Number(env.PICTURE_LIMIT_GB ?? DEFAULT_LIMIT_GB) * 1e9;
    if (!usage || Date.now() - usage.at > RECOUNT_MS) usage = await countUsage(bucket);
    if (usage.bytes + size > limit) return fail(507, "Picture storage is full");
    usage.bytes += size;
    await bucket.put(key, request.body);
    return Response.json({ ok: true });
  }

  return fail(405, "Method not allowed");
}
