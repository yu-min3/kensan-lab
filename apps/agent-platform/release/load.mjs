import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function loadRelease(agent, env = process.env) {
  const { AGENT_RELEASE_FILE: path, AGENT_RELEASE_SHA256: expected } = env;
  if (path === undefined && expected === undefined) return;
  if (!path || !/^[a-f0-9]{64}$/.test(expected || ""))
    throw new Error(
      "Configure both AGENT_RELEASE_FILE and AGENT_RELEASE_SHA256",
    );
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== expected)
    throw new Error("Runtime release digest mismatch");
  const config = JSON.parse(bytes);
  if (config.agent !== agent || config.schema !== 1)
    throw new Error("Wrong runtime release");
  return { digest: expected, config };
}
