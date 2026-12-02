// Device key and PKCS#10 CSR (ECDSA P-256, ecdsa-with-SHA256), minimal hand-rolled DER.
import { createHash, createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';

const derLength = (n: number): Buffer =>
  n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]);

const tlv = (tag: number, ...content: Buffer[]): Buffer => {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
};

export interface DeviceKeyPair {
  privateKey: KeyObject;
  publicKey: KeyObject;
}

export const generateDeviceKey = (): DeviceKeyPair => generateKeyPairSync('ec', { namedCurve: 'P-256' });

export const spkiDer = (key: KeyObject): Buffer => key.export({ type: 'spki', format: 'der' });

/** SHA-256 of the DER SubjectPublicKeyInfo: the device identity (ADa) and the plugin pin format. */
export const spkiSha256 = (key: KeyObject): Buffer => createHash('sha256').update(spkiDer(key)).digest();

export function makeCsr(keys: DeviceKeyPair, commonName: string): Buffer {
  const info = tlv(
    0x30,
    tlv(0x02, Buffer.from([0])),
    tlv(0x30, tlv(0x31, tlv(0x30, tlv(0x06, Buffer.from('550403', 'hex')), tlv(0x0c, Buffer.from(commonName))))),
    spkiDer(keys.publicKey),
    Buffer.from('a000', 'hex'),
  );
  const signature = createSign('sha256').update(info).sign({ key: keys.privateKey, dsaEncoding: 'der' });
  return tlv(
    0x30,
    info,
    tlv(0x30, tlv(0x06, Buffer.from('2a8648ce3d040302', 'hex'))),
    tlv(0x03, Buffer.from([0]), signature),
  );
}
