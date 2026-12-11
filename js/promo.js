// Promo codes for solving the cube puzzle, like CUBE-7F3A-K9Q2: four random letters, then
// four that hash them. /admin checks a code someone sends by hashing again. The site has no
// server, so this tells real codes from typos and made-up ones, but anyone who reads this
// file can make them.

const ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 32 letters, without 0/O and 1/I
const SALT = 'yacube-rubik';

/** FNV-1a, 32 bits. */
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Four letters, five bits each, of the hash of `body`. */
function sign(body) {
  let h = hash(SALT + body), out = '';
  for (let i = 0; i < 4; i++, h >>>= 5) out += ABC[h & 31];
  return out;
}

export function makeCode() {
  const body = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => ABC[b & 31]).join('');
  return `CUBE-${body}-${sign(body)}`;
}

/** Whether `code` is one makeCode made; case, spaces and missing dashes don't matter. */
export function checkCode(code) {
  const m = /^CUBE-?([2-9A-Z]{4})-?([2-9A-Z]{4})$/.exec(String(code).toUpperCase().replace(/\s+/g, ''));
  return !!m && sign(m[1]) === m[2];
}
