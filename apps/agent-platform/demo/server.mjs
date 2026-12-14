import { createDemoServer } from "./demo.mjs";

const server = createDemoServer({
  origin: process.env.MODEL_GATEWAY_ORIGIN,
  tokenFile: process.env.WORKLOAD_TOKEN_FILE,
});
server.listen(
  Number(process.env.DEMO_PORT || 8080),
  process.env.DEMO_HOST || "127.0.0.1",
  () => {
    const { address, port } = server.address();
    console.log(`Agent Playground listening on ${address}:${port}`);
  },
);
