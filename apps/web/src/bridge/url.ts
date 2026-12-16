/**
 * The only bridge address shape the renderer accepts
 * (`docs/interface-contracts.md` §8): `http://127.0.0.1:<1024..65535>/v1/<64 lowercase hex>/`.
 * Userinfo, queries, fragments, host aliases, uppercase or percent-encoded tokens are
 * rejected instead of normalised: a wrong address must surface as a credential error,
 * never as a silently different endpoint.
 */
export interface BridgeEndpoint {
  readonly baseUrl: string;
  readonly origin: string;
  readonly port: number;
  readonly token: string;
}

const BRIDGE_URL = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/v1\/([0-9a-f]{64})\/?$/;

export function parseBridgeUrl(raw: string): BridgeEndpoint | null {
  const match = BRIDGE_URL.exec(raw.trim());
  if (!match) return null;
  const portText = match[1]!;
  const port = Number(portText);
  // Reject leading zeros: "17853" is canonical, "017853" is a different string.
  if (String(port) !== portText || port < 1024 || port > 65535) return null;
  const origin = 'http://127.0.0.1:' + port;
  const token = match[2]!;
  return { origin, port, token, baseUrl: origin + '/v1/' + token + '/' };
}
