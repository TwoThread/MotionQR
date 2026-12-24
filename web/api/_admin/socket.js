// A small Redis client for a socket on this machine: one connection, and each
// call is a MULTI/EXEC transaction. Speaks RESP2.
import net from "node:net";

const PATIENCE_MS = 8000; // no answer for this long: give up on the connection
let connection = null;

/** One reply starting at `at`: [value, next position], or null if incomplete. */
function read(buffer, at) {
  const end = buffer.indexOf("\r\n", at);
  if (end < 0) return null;
  const kind = String.fromCharCode(buffer[at]), line = buffer.toString("utf8", at + 1, end), next = end + 2;
  if (kind === "+") return [line, next];
  if (kind === "-") return [new Error(`redis: ${line}`), next];
  if (kind === ":") return [Number(line), next];
  const size = Number(line);
  if (size < 0) return [null, next];
  if (kind === "$") return buffer.length < next + size + 2 ? null : [buffer.toString("utf8", next, next + size), next + size + 2];
  const list = [];
  let position = next;
  for (let i = 0; i < size; i++) {
    const item = read(buffer, position);
    if (!item) return null;
    list.push(item[0]);
    position = item[1];
  }
  return [list, position];
}

const encode = parts => `*${parts.length}\r\n${parts.map(part => `$${Buffer.byteLength(String(part))}\r\n${part}\r\n`).join("")}`;

function connect(path) {
  const socket = net.connect(path), waiting = [];
  let chunks = [], size = 0;
  const self = { waiting, socket };
  const close = error => {
    if (connection === self) connection = null; // the next call connects again
    socket.destroy();
    for (const { reject } of waiting.splice(0)) reject(error);
  };
  socket.setTimeout(PATIENCE_MS, () => waiting.length && close(new Error("redis does not answer")));
  socket.on("error", close);
  socket.on("close", () => close(new Error("redis closed the connection")));
  socket.on("data", chunk => {
    chunks.push(chunk);
    size += chunk.length;
    if (chunk[chunk.length - 1] !== 10) return; // every reply ends with a line break
    let buffer = Buffer.concat(chunks, size), at = 0;
    for (let reply; at < buffer.length && (reply = read(buffer, at)); at = reply[1]) waiting.shift().resolve(reply[0]);
    buffer = buffer.subarray(at);
    chunks = buffer.length ? [buffer] : [];
    size = buffer.length;
  });
  return self;
}

export async function transaction(path, commands) {
  const { socket, waiting } = (connection ??= connect(path));
  const all = [["MULTI"], ...commands, ["EXEC"]];
  const replies = Promise.all(all.map(() => new Promise((resolve, reject) => waiting.push({ resolve, reject }))));
  socket.write(all.map(encode).join(""));
  const results = (await replies).at(-1);
  if (results instanceof Error) throw results;
  return results.map(result => {
    if (result instanceof Error) throw result;
    return result;
  });
}
export const disconnect = () => connection?.socket.end();
