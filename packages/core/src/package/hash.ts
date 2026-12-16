/**
 * SHA-256 helpers shared by the package writer and reader.
 *
 * Uses the platform WebCrypto digest (`crypto.subtle`), which exists in every
 * supported runtime (Node 18+, Chromium/WebView2, Wallpaper Engine's CEF); no
 * third-party hashing dependency is bundled.
 */

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('crypto.subtle is unavailable; cannot hash package entries');
  }
  type DigestInput = Parameters<typeof subtle.digest>[1];
  const digest = await subtle.digest('SHA-256', data as unknown as DigestInput);
  const bytes = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}
