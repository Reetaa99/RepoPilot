import { Buffer } from "node:buffer";

export const MAX_FILE_BYTES = 256 * 1024;
const MINIFIED_LINE_LENGTH = 1_000;

const binaryExtension = /\.(?:avif|bmp|gif|ico|jpe?g|png|webp|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|rar|tar|exe|dll|so|dylib|class|jar|wasm|bin|woff2?|ttf|otf|mp[34]|wav|ogg|mov|webm|sqlite3?)$/i;
const minifiedName = /(?:^|[.-])min\.(?:[cm]?js|css|html?|svg)(?:\.map)?$/i;
const sensitiveSegment = /^(?:\.env(?:[.-].*)?|\.envrc|\.ssh|\.aws|\.gnupg|\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|\.htpasswd|\.kube|\.docker)$/i;
const sensitiveName = /^(?:(?:credentials?|secrets?|service[-_]?accounts?|passwords?)(?:[._-].*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|terraform\.tfstate(?:\..*)?)$/i;
const sensitiveExtension = /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|tfvars)$/i;

// Defense in depth for recognizable credentials under an ordinary filename.
// This is not a general-purpose secret scanner.
const secretContent = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,})\b/;
const binaryControl = /[\u0000-\u0008\u000e-\u001f\u007f]/u;

/** Check tree metadata before reading a file. Unknown size is checked later. */
export function shouldIndexFile(path: string, sizeBytes?: number | null): boolean {
  if (sizeBytes != null && (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_FILE_BYTES)) {
    return false;
  }

  const segments = path.split(/[/\\]/);
  const name = segments[segments.length - 1];
  return Boolean(name.trim()) &&
    !segments.some((segment) => sensitiveSegment.test(segment)) &&
    !sensitiveName.test(name) &&
    !sensitiveExtension.test(name) &&
    !binaryExtension.test(name) &&
    !minifiedName.test(name);
}

/** Decode and screen local content without changing its source text. */
export function getIndexableText(path: string, content: string | Uint8Array): string | null {
  if (!shouldIndexFile(path)) return null;

  const sizeBytes = typeof content === "string" ? Buffer.byteLength(content, "utf8") : content.byteLength;
  if (sizeBytes === 0 || sizeBytes > MAX_FILE_BYTES) return null;

  let text: string;
  try {
    // Strict decoding rejects malformed UTF-8; ignoreBOM preserves the BOM in the text.
    text = typeof content === "string" ? content : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content);
  } catch {
    return null;
  }

  if (!text.trim() || binaryControl.test(text) || secretContent.test(text)) return null;

  // Catch bundles without a .min suffix, without rejecting ordinary source
  // just because one line in a larger file happens to be long.
  const lines = text.split(/\r\n|\n|\r/).map((line) => line.trim()).filter(Boolean);
  const longLines = lines.filter((line) => line.length > MINIFIED_LINE_LENGTH);
  if (longLines.length > lines.length / 2) return null;

  return text;
}