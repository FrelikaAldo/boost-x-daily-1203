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

/** Posts from make.fun's own account never count; it is the account you answer, not yours. */
const RESERVED_HANDLE = "makefunai";

type PostAddress = {
  /** the address exactly as it will be handed in */
  address: string;
  /** the status id, used to spot the same post named twice */
  id: string;
};

/** What validatePosts reports: the addresses that passed, and every problem it found. */
type Validation = {
  posts: PostAddress[];
  errors: string[];
};

/** A refusal we raise on purpose: bad input, not a broken machine. */
class InvalidPosts extends Error {}

/** Validate one entry of "posts"; return the address, or one reason it is refused. */
function readAddress(value: unknown, index: number): PostAddress | string {
  const where = `posts[${index}]`;

  if (typeof value !== "string") {
    return `${where} must be a string, got ${JSON.stringify(value)}`;
  }
  const raw: string = value;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return `${where} is not a URL: ${JSON.stringify(raw)}`;
  }

  if (url.protocol !== "https:") {
    return `${where} must use https: ${raw}`;
  }
  if (!POST_HOSTS.has(url.hostname.toLowerCase())) {
    return `${where} must point at x.com or twitter.com: ${raw}`;
  }
  if (url.port !== "" || url.username !== "" || url.password !== "") {
    return `${where} must carry no port or credentials: ${raw}`;
  }
  if (url.search !== "" || url.hash !== "") {
    return `${where} must carry no ?query or #fragment, id digits only: ${raw}`;
  }

  const match = POST_PATH.exec(url.pathname);
  if (match === null) {
    return `${where} must look like https://x.com/<handle>/status/<id>: ${raw}`;
  }

  if (match[1].toLowerCase() === RESERVED_HANDLE) {
    return (
      `${where} points at @${RESERVED_HANDLE}, make.fun's own account; ` +
      `it never counts, use a post of your own: ${raw}`
    );
  }

  return { address: raw, id: match[2] };
}

/**
 * Check the file text and report every problem at once.
 * Pure: no I/O, no throwing, so the same text always yields the same verdict.
 */
function validatePosts(text: string, sourcePath: string): Validation {
  const errors: string[] = [];
  const posts: PostAddress[] = [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { posts, errors: [`${sourcePath} is not valid JSON: ${reason}`] };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      posts,
      errors: [
        `${sourcePath} must hold a JSON object like {"posts": ["https://x.com/<handle>/status/<id>"]}`,
      ],
    };
  }

  const entries: unknown = (parsed as { posts?: unknown }).posts;
  if (!Array.isArray(entries)) {
    const got = entries === undefined ? "nothing" : typeof entries;
    return { posts, errors: [`"posts" must be an array of X post addresses, got ${got}`] };
  }
  if (entries.length < MIN_POSTS || entries.length > MAX_POSTS) {
    return {
      posts,
      errors: [`"posts" must hold ${MIN_POSTS} to ${MAX_POSTS} addresses, found ${entries.length}`],
    };
  }

  const seen = new Map<string, number>();
  entries.forEach((value, index) => {
    const result = readAddress(value, index);
    if (typeof result === "string") {
      errors.push(result);
      return;
    }
    const earlier = seen.get(result.id);
    if (earlier !== undefined) {
      errors.push(
        `posts[${index}] repeats the post named by posts[${earlier}] (status ${result.id}); ` +
          `name one post of yours per make.fun post`,
      );
      return;
    }
    seen.set(result.id, index);
    posts.push(result);
  });

  return { posts, errors };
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
    const reason = err instanceof Error ? err.message : String(err);
    throw new InvalidPosts(`cannot read ${sourcePath}: ${reason}`);
  }

  const { posts, errors } = validatePosts(text, sourcePath);
  if (errors.length > 0) {
    throw new InvalidPosts(errors.join("\n"));
  }

  try {
    await mkdir(outputDir, { recursive: true });
    await copyFile(sourcePath, destinationPath);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new InvalidPosts(`cannot write ${destinationPath}: ${reason}`);
  }

  const count = posts.length;
  process.stdout.write(`copied ${count} post${count === 1 ? "" : "s"} to ${destinationPath}\n`);
}

main().catch((err: unknown) => {
  const detail = err instanceof Error ? err.message : String(err);
  const label = err instanceof InvalidPosts ? `invalid ${POSTS_FILENAME}` : "failed";
  for (const line of detail.split("\n")) {
    process.stderr.write(`make.fun boost-posts: ${label}: ${line}\n`);
  }
  process.exitCode = 1;
});
