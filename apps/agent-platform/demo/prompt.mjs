export async function readPrompt(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) return { status: 413, error: "input_too_large" };
    chunks.push(chunk);
  }
  let input;
  try {
    const body = size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    input = body.input ?? "Reply with just LAB_OK.";
  } catch {
    return { status: 400, error: "invalid_json" };
  }
  if (typeof input !== "string" || !input.trim() || input.length > 500) {
    return { status: 400, error: "invalid_input" };
  }
  return { input };
}
