// Identity is a keypair. There are no accounts: your address is the hash of your signing key.
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman,
  generateKeyPairSync, hkdfSync, randomBytes, sign, verify,
} from "node:crypto";

export const b64 = (buf) => Buffer.from(buf).toString("base64url");
export const unb64 = (str) => Buffer.from(str, "base64url");
export const newId = () => b64(randomBytes(12));
export const addressOf = (signPub) => createHash("sha256").update(unb64(signPub)).digest("hex").slice(0, 40);

const jwkPub = (crv, x) => createPublicKey({ key: { kty: "OKP", crv, x }, format: "jwk" });
const jwkPriv = (crv, x, d) => createPrivateKey({ key: { kty: "OKP", crv, x, d }, format: "jwk" });

function keypair(type) {
  const { x, d } = generateKeyPairSync(type).privateKey.export({ format: "jwk" });
  return { pub: x, priv: d };
}

export function createIdentity() {
  const s = keypair("ed25519");
  const b = keypair("x25519");
  return { address: addressOf(s.pub), signPub: s.pub, signPriv: s.priv, boxPub: b.pub, boxPriv: b.priv };
}

export const signText = (me, text) =>
  b64(sign(null, Buffer.from(text), jwkPriv("Ed25519", me.signPub, me.signPriv)));

// Must match the relay's copy in relay/src/index.js.
const signedPart = (e) => `parrot-msg:${[e.v, e.id, e.to, e.from, e.signPub, e.epk, e.iv, e.ct].join(":")}`;

function boxKey(shared, epk, recipientPub) {
  const info = Buffer.concat([Buffer.from("parrot-box-v1"), unb64(epk), unb64(recipientPub)]);
  return Buffer.from(hkdfSync("sha256", shared, Buffer.alloc(0), info, 32));
}

function encrypt(key, plain, aad) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { iv: b64(iv), ct: b64(ct) };
}

function decrypt(key, iv, ct, aad) {
  const raw = unb64(ct);
  const decipher = createDecipheriv("aes-256-gcm", key, unb64(iv), { authTagLength: 16 }).setAAD(Buffer.from(aad));
  decipher.setAuthTag(raw.subarray(-16));
  return Buffer.concat([decipher.update(raw.subarray(0, -16)), decipher.final()]).toString("utf8");
}

// Encrypt for one recipient, then sign, so the relay can check the sender but never read the text.
export function seal(me, to, body, id = newId()) {
  const eph = generateKeyPairSync("x25519");
  const epk = eph.privateKey.export({ format: "jwk" }).x;
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: jwkPub("X25519", to.boxPub) });
  const inner = JSON.stringify({ ...body, from: me.address, to: to.address });
  const e = { v: 1, id, to: to.address, from: me.address, signPub: me.signPub, epk, ...encrypt(boxKey(shared, epk, to.boxPub), inner, id) };
  return { ...e, sig: signText(me, signedPart(e)) };
}

export function open(me, e) {
  if (e.v !== 1 || e.to !== me.address || addressOf(e.signPub) !== e.from) throw new Error("bad envelope");
  if (!verify(null, Buffer.from(signedPart(e)), jwkPub("Ed25519", e.signPub), unb64(e.sig))) throw new Error("bad signature");
  const shared = diffieHellman({ privateKey: jwkPriv("X25519", me.boxPub, me.boxPriv), publicKey: jwkPub("X25519", e.epk) });
  const inner = JSON.parse(decrypt(boxKey(shared, e.epk, me.boxPub), e.iv, e.ct, e.id));
  if (inner.from !== e.from || inner.to !== me.address) throw new Error("envelope does not match its contents");
  return inner;
}

// Files go in parts. Each part is tied to its file and place, so parts can't be swapped, reordered or left out.
export const newFileKey = () => b64(randomBytes(32));
const partName = (id, n, parts) => `parrot-file:${id}:${n}:${parts}`;
export function sealPart(key, id, n, parts, bytes) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", unb64(key), iv).setAAD(Buffer.from(partName(id, n, parts)));
  return Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}
export function openPart(key, id, n, parts, sealed) {
  const decipher = createDecipheriv("aes-256-gcm", unb64(key), sealed.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(partName(id, n, parts)));
  decipher.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()]);
}

// An invite code is a 16-byte secret. The relay stores the invite under a hash of it, encrypted with a key derived
// from it, so the relay can neither read an invite nor swap in different keys.
export const newInviteCode = () => b64(randomBytes(16));
export const inviteId = (code) => createHash("sha256").update(`parrot-invite:${code}`).digest("hex");
const inviteKey = (code) => Buffer.from(hkdfSync("sha256", unb64(code), Buffer.alloc(0), "parrot-invite-v1", 32));
export const sealInvite = (code, data) => encrypt(inviteKey(code), JSON.stringify(data), "invite");
export const openInvite = (code, { iv, ct }) => JSON.parse(decrypt(inviteKey(code), iv, ct, "invite"));
