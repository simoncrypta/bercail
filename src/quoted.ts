// bash's printf %q in a UTF-8 locale: $'...' when a character is not printable, else backslashes.
const UNPRINTABLE = /[\p{Cc}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/u;
// ansic_quote's escapes: ESC as \E, then BEL, VT, BS, FF, LF, CR, TAB, backslash and quote.
const ANSI_C = new Map(Array.from("\u001b\u0007\v\b\f\n\r\t\\'", (c, i) => [c, `\\${String.raw`Eavbfnrt\'`[i]}`]));
// A character it writes as its UTF-8 bytes in octal.
const octal = (c: string) => Array.from(Buffer.from(c), (byte) => `\\${byte.toString(8).padStart(3, "0")}`).join("");
export const quoted = (value: string) => {
  if (value === "") {
    return "''";
  }
  if (!UNPRINTABLE.test(value)) {
    return value.replaceAll(/[ \t\n!"$&'()*,;<>?[\\\]^`{|}]|^[#~]|(?<=[:=])~/g, String.raw`\$&`);
  }
  return `$'${Array.from(value, (c) => ANSI_C.get(c) ?? (UNPRINTABLE.test(c) ? octal(c) : c)).join("")}'`;
};
