import { expect, test } from "vitest";
import { getIndexableText, MAX_FILE_BYTES, shouldIndexFile } from "../../src/lib/indexing/filters";

test.each(["Assets/Game.cs", "src/main.ts", ".gitignore", "Dockerfile"])("accepts normal source and text metadata: %s", (path) => {
  expect(shouldIndexFile(path)).toBe(true);
  expect(getIndexableText(path, "a normal line\n")).toBe("a normal line\n");
});

test.each([
  "Assets/icon.PNG", "vendor/module.dll", "backup/archive.zip", "vendor/app.min.js",
  "style/theme.MIN.CSS", "app/.env.local", "app/.env/production", "app\\.env.production",
  ".ssh/config", ".npmrc", "config/credentials.json", "certs/private.PEM", "state/terraform.tfstate.backup",
])("rejects a binary, minified, or sensitive path: %s", (path) => {
  expect(shouldIndexFile(path)).toBe(false);
  expect(getIndexableText(path, "otherwise indexable")).toBeNull();
});

test("checks the size supplied by tree metadata when available", () => {
  expect(shouldIndexFile("src/main.ts", null)).toBe(true);
  expect(shouldIndexFile("src/main.ts", MAX_FILE_BYTES)).toBe(true);
  expect(shouldIndexFile("src/main.ts", MAX_FILE_BYTES + 1)).toBe(false);
  expect(shouldIndexFile("src/main.ts", 0)).toBe(false);
  expect(shouldIndexFile("src/main.ts", -1)).toBe(false);
});

test("checks the actual UTF-8 byte limit, including multibyte characters", () => {
  const text = "é\n".repeat((MAX_FILE_BYTES - 1) / 3) + "x";
  expect(getIndexableText("src/main.ts", text)).toBe(text);
  expect(getIndexableText("src/main.ts", text + "é")).toBeNull();
  expect(getIndexableText("src/main.ts", new Uint8Array(MAX_FILE_BYTES + 1))).toBeNull();
});

test.each(["", " \t\r\n", "text\u0000more", "text\u0001more", new Uint8Array([0xc3, 0x28])])(
  "rejects empty or binary content: %j", (content) => {
    expect(getIndexableText("src/main.ts", content)).toBeNull();
  },
);

test("keeps valid UTF-8 bytes, including the original BOM and Unicode text", () => {
  const text = "\ufeff// café\r\n";
  expect(getIndexableText("src/main.ts", new TextEncoder().encode(text))).toBe(text);
});

test("screens likely minified content even when the path has no .min suffix", () => {
  const longLine = "const a=1;".repeat(200);
  expect(getIndexableText("src/bundle.js", `// banner\n${longLine}\n${longLine}\n`)).toBeNull();
  const mixedSource = `// first\n${longLine}\n// last\n`;
  expect(getIndexableText("src/main.ts", mixedSource)).toBe(mixedSource);
});

test("rejects recognizable secret content under an ordinary filename", () => {
  const privateKeyMarker = "-----BEGIN OPENSSH PRIVATE KEY-----";
  const fakeToken = "ghp_" + "x".repeat(32);
  expect(getIndexableText("notes.txt", `${privateKeyMarker}\nplaceholder`)).toBeNull();
  expect(getIndexableText("src/main.ts", `const token = '${fakeToken}';`)).toBeNull();
});