// Exercise the real MCP transport and image download without contacting Figma.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (url === "https://api.figma.com/v1/images/example?ids=1%3A2&format=png&scale=1") {
    return Response.json({ images: { "1:2": "https://fixture.invalid/frame.png" } });
  }
  if (url === "https://fixture.invalid/frame.png") {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    return new Response(Buffer.from(png, "base64"), { headers: { "Content-Type": "image/png" } });
  }
  if (String(url).startsWith("https://api.figma.com/")) throw new Error("Unexpected Figma request");
  return originalFetch(url, options);
};
