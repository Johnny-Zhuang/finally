import { once } from 'node:events';
import net from 'node:net';

/**
 * A TCP proxy in front of the app whose connections can really be cut.
 * `context.setOffline(true)` is no use here: Chromium keeps an EventSource that is already open streaming.
 */
export async function startProxy(target: string) {
  const { hostname, port } = new URL(target);
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(port || 80), hostname);
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ]) {
      sockets.add(from);
      from.pipe(to);
      from.on('error', () => to.destroy());
      from.on('close', () => {
        sockets.delete(from);
        to.destroy();
      });
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const proxyPort = (server.address() as net.AddressInfo).port;

  /** Drops every connection and refuses new ones. */
  const cut = async () => {
    const closed = once(server, 'close');
    server.close();
    for (const socket of sockets) socket.destroy();
    await closed;
  };
  const restore = async () => {
    server.listen(proxyPort, '127.0.0.1');
    await once(server, 'listening');
  };
  return { url: `http://127.0.0.1:${proxyPort}/`, cut, restore };
}
