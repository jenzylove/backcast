// kind: 'nodata' (source reachable, no row), 'unreachable', 'needskey', 'unsupported'
export class SourceError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}
export const noData = (m) => new SourceError('nodata', m);
export const unreachable = (m) => new SourceError('unreachable', m);
export const needsKey = (m) => new SourceError('needskey', m);
export const unsupported = (m) => new SourceError('unsupported', m);
export function wrapNet(e, name) {
  if (e instanceof SourceError) return e;
  if (e.status === 404) return noData(`${name} has no published file for that date.`);
  if (e.status === 401 || e.status === 403) return needsKey(`${name} does not give out that history without a login.`);
  if (e.status === 429) return unreachable(`${name} is limiting requests right now. Try again in a minute.`);
  return unreachable(`${name} could not be reached from this machine.`);
}
