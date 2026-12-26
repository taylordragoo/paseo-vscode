/** Resolve a folder tab using the daemon's path style, even in a browser on another OS. */
export function resolveFolder(base: string, relative: string): string {
  const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(base);
  const separator = windows ? "\\" : "/";
  const split = (value: string) => windows ? value.split(/[\\/]/) : value.split("/");
  if (windows && /^(?:[a-z]:[\\/]|\\\\)/i.test(relative)) return relative;
  const parts = split(base);
  const root = windows && base.startsWith("\\\\") ? 4 : 1;
  if (!parts.at(-1) && parts.length > root) parts.pop();
  for (const part of split(relative)) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > root) parts.pop();
    } else parts.push(part);
  }
  return parts.join(separator) + (parts.length === root ? separator : "");
}
