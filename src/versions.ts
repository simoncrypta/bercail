// x.y.z versions, read and compared as Bash's parse_version and version_at_least (lib/deps.sh).
export const XYZ = /^(\d+)\.(\d+)\.(\d+)$/;

// parse_version on the bytes $(... --version) leaves, NULs dropped: the first
// x.y.z word, a leading v dropped, words split on IFS's ASCII space, tab, CR and LF alone.
export const versionIn = (stdout: string) =>
  stdout
    .replaceAll("\0", "")
    .split(/[ \t\r\n]+/)
    .map((word) => word.replace(/^v/, ""))
    .find((word) => XYZ.test(word));

// An x.y.z's parts as Bash's signed 64-bit arithmetic wraps them.
const wrapped = (version: string) => version.split(".").map((part) => BigInt.asIntN(64, BigInt(part)));

// version_at_least VERSION MIN, both x.y.z.
export const atLeast = (version: string, min: string) => {
  const [have, need] = [wrapped(version), wrapped(min)];
  const at = have.findIndex((part, i) => part !== need[i]);
  return at < 0 || (have[at] ?? 0n) > (need[at] ?? 0n);
};
