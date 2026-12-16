// A loopback-only SMTP sink for the standalone Next process. No mail leaves the test.
import { createServer, type Socket } from "node:net";

export async function startSmtp() {
  const sockets = new Set<Socket>();
  const messages: string[] = [];
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.write("220 localhost\r\n");
    let buffer = "",
      body: string | null = null;

    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let end: number;

      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);

        buffer = buffer.slice(end + 2);

        if (body !== null) {
          if (line !== ".") {
            body += line + "\r\n";
            continue;
          }

          messages.push(body);
          body = null;
        } else if (line === "DATA") {
          body = "";
          socket.write("354 Send message\r\n");
          continue;
        } else if (line === "QUIT") {
          socket.end("221 Bye\r\n");
          break;
        }

        socket.write("250 OK\r\n");
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();

  if (!address || typeof address === "string") throw new Error("Missing SMTP port");

  return {
    env: {
      LIMPET_SMTP_HOST: "127.0.0.1",
      LIMPET_SMTP_SECURITY: "none",
      LIMPET_SMTP_PORT: String(address.port),
      LIMPET_SMTP_USERNAME: "",
      LIMPET_SMTP_PASSWORD: "",
      LIMPET_SMTP_FROM: "test@example.com",
    },
    async nextMessage() {
      const deadline = Date.now() + 5000;

      while (messages.length === 0) {
        if (Date.now() >= deadline) throw new Error("No SMTP delivery");

        await Bun.sleep(20);
      }

      return messages.shift()!.replaceAll("=\r\n", "").replaceAll("=3D", "=");
    },
    stop() {
      for (const socket of sockets) socket.destroy();

      server.close();
    },
  };
}
