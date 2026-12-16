export interface Peer {
  issuer: string;
  clinical: string;
  imaging: string;
  archive: string;
  file: Uint8Array<ArrayBuffer>;
  hapi: string;
  study: string;
  inspectorId: string;
  appKey: JsonWebKey;
  backendId?: string;
  privateKey: JsonWebKey & { kid: string; alg: string };
  publicKeys: { keys: JsonWebKey[] };
  discovery: { clinical: any; imaging: any };
}
