/**
 * make.fun boost-posts entrypoint (Node 22, standard library only).
 *
 * 1. read POSTS.json from MAKEFUN_BOT_DIR (default /bot)
 * 2. validate that "posts" is an array of 1 to 4 X post addresses
 * 3. create MAKEFUN_OUTPUT_DIR (default /output) recursively
 * 4. copy POSTS.json there byte for byte
 * 5. print one summary line and exit 0
 *
 * Anything that does not validate is reported on stderr and exits 1.
 */

import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const POSTS_FILENAME = "POSTS.json";
const MIN_POSTS = 1;
const MAX_POSTS = 4;

/** https://x.com/<handle>/status/<id> -- handle 1-15 word chars, id digits only. */
const POST_PATH = /^\/([A-Za-z0-9_]{1,15})\/status\/([0-9]{1,25})$/;
const POST_HOSTS = new Set(["x.com", "twitter.com", "www.x.com", "www.twitter.com"]);

type PostAddress = {
  /** the address exactly as it will be handed in */
  address: string;
  /** the status id, used to spot the same post named twice */
  id: string;
};

/** A refusal we raise on purpose: bad input, not a broken machine. */
class InvalidPosts extends Error {}

function invalid(message: string): never {
  throw new InvalidPosts(message);
}

/** Validate one entry of "posts" and return it unchanged. */
function readAddress(value: unknown, index: number): PostAddress {
  const where = `posts[${index}]`;

  if (typeof value !== "string") {
    invalid(`${where} must be a string, got ${JSON.stringify(value)}`);
  }
  const raw: string = value;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalid(`${where} is not a URL: ${JSON.stringify(raw)}`);
  }

  if (url.protocol !== "https:") {
    invalid(`${where} must use https: ${raw}`);
  }
  if (!POST_HOSTS.has(url.hostname.toLowerCase())) {
    invalid(`${where} must point at x.com or twitter.com: ${raw}`);
  }
  if (url.port !== "" || url.username !== "" || url.password !== "") {
    invalid(`${where} must carry no port or credentials: ${raw}`);
  }
  if (url.search !== "" || url.hash !== "") {
    invalid(`${where} must carry no ?query or #fragment, id digits only: ${raw}`);
  }

  const match = POST_PATH.exec(url.pathname);
  if (match === null) {
    invalid(`${where} must look like https://x.com/<handle>/status/<id>: ${raw}`);
  }

  return { address: raw, id: match[2] };
}

/** Parse the file text and return the validated addresses. */
function readPosts(text: string, sourcePath: string): PostAddress[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return invalid(`${sourcePath} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    invalid(`${sourcePath} must hold a JSON object like {"posts": ["https://x.com/<handle>/status/<id>"]}`);
  }

  const posts: unknown = (parsed as { posts?: unknown }).posts;
  if (!Array.isArray(posts)) {
    invalid(`"posts" must be an array of X post addresses, got ${posts === undefined ? "nothing" : typeof posts}`);
  }
  if (posts.length < MIN_POSTS || posts.length > MAX_POSTS) {
    invalid(`"posts" must hold ${MIN_POSTS} to ${MAX_POSTS} addresses, found ${posts.length}`);
  }

  const addresses = posts.map(readAddress);
  const seen = new Set<string>();
  for (const post of addresses) {
    if (seen.has(post.id)) {
      invalid(`"posts" names the same post twice (status ${post.id}); one post of yours per make.fun post`);
    }
    seen.add(post.id);
  }

  return addresses;
}

async function main(): Promise<void> {
  // Empty environment counts as unset, so a blank variable cannot spray files into the cwd.
  const botDir = process.env.MAKEFUN_BOT_DIR || "/bot";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  const sourcePath = join(botDir, POSTS_FILENAME);
  const destinationPath = join(outputDir, POSTS_FILENAME);

  let text: string;
  try {
    text = await readFile(sourcePath, "utf8");
  } catch (err) {
    return invalid(`cannot read ${sourcePath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  const posts = readPosts(text, sourcePath);

  try {
    await mkdir(outputDir, { recursive: true });
    await copyFile(sourcePath, destinationPath);
  } catch (err) {
    return invalid(`cannot write ${destinationPath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  const count = posts.length;
  process.stdout.write(`copied ${count} post${count === 1 ? "" : "s"} to ${destinationPath}\n`);
}

main().catch((err: unknown) => {
  const detail = err instanceof Error ? err.message : String(err);
  const label = err instanceof InvalidPosts ? `invalid ${POSTS_FILENAME}` : "failed";
  process.stderr.write(`make.fun boost-posts: ${label}: ${detail}\n`);
  process.exitCode = 1;
});