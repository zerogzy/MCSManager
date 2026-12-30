import http from "http";
import os from "os";

const server = http
  .createServer((_, response) => response.end("answered"))
  .listen(0, async () => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}`);
    console.log(
      "SHOWN",
      os.cpus().length,
      os.availableParallelism(),
      os.totalmem(),
      await response.text()
    );
    server.close();
    server.closeAllConnections();
  });
