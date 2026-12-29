// The gateway's two doors (the agents' and the owner's): a socket file on a Mac; on Windows a named pipe, since Node
// has no socket files there. A socket path maps to one pipe name, so the gateway and every client that agree on the
// path agree on the pipe. Who may open a pipe is set when the gateway makes it (setup gives the agents' pipe to the
// owner's account only); a socket file's mode does that on a Mac.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { EventEmitter } from 'node:events';

export const WIN = process.platform === 'win32';
export const PIPE = '\\\\.\\pipe\\';
export function door(path) {
  if (!WIN || path.startsWith(PIPE)) return path;
  return PIPE + 'batcave-' + createHash('sha256').update(resolve(path).toLowerCase()).digest('hex').slice(0, 24);
}

// On a Mac the owner's tool closes its side when its request is done (a half-close) and still reads the answer. Node's
// named pipes on Windows can't do that (closing one side breaks the pipe), so there the request travels in frames
// (4-byte length, then the bytes) and an empty frame says it is done. The tool wraps its side (requestSide), the
// gateway its own (answerSide); on a Mac both are the connection itself.
const frame = d => { const b = Buffer.from(d), n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]); };
export function requestSide(conn) {
  if (!WIN) return conn;
  return { write: d => conn.write(frame(d)), end: () => conn.write(frame('')) };
}
export function answerSide(conn) {
  if (!WIN) return conn;
  const events = new EventEmitter(), parts = []; let have = 0, done = false;
  const finish = () => { if (!done) { done = true; events.emit('end'); } };
  conn.on('data', d => {
    parts.push(d); have += d.length;
    while (!done && have >= 4) {
      const buf = parts.length > 1 ? Buffer.concat(parts) : parts[0]; parts.length = 0; parts.push(buf);
      const n = buf.readUInt32BE(0);
      if (buf.length < 4 + n) break;
      const piece = buf.subarray(4, 4 + n);
      parts[0] = buf.subarray(4 + n); have = parts[0].length;
      if (n === 0) finish(); else events.emit('data', piece);
    }
  });
  conn.on('end', finish);   // a tool that went away: what came is all there is
  return {
    on(name, f) { (name === 'data' || name === 'end' ? events : conn).on(name, f); return this; },
    write: (...a) => conn.write(...a), end: (...a) => conn.end(...a), destroy: (...a) => conn.destroy(...a),
  };
}
