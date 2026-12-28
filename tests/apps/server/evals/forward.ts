import { connect, createServer } from "node:net";

const port = Number(process.argv[2]);

createServer((client) => {
  const ollama = connect(port, "host.docker.internal");
  client.on("error", () => ollama.destroy());
  ollama.on("error", () => client.destroy());
  client.pipe(ollama).pipe(client);
}).listen(11434, "127.0.0.1");
