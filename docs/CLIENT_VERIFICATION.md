# Independent MCP client verification

Phase 2 is not complete until an independently maintained MCP client can discover and invoke a KINETIQ tool.

## Official TypeScript SDK smoke test

This repository pins the official MCP TypeScript v2 client as a development dependency. It uses automatic protocol-era negotiation so the client detects the 2026-07-28 per-request metadata protocol rather than assuming the older `initialize` handshake.

1. Use Node.js 22.18 or newer.
2. Install the development dependencies:

   ```sh
   npm install
   ```

3. Start KINETIQ in one terminal:

   ```sh
   npm start
   ```

4. In a second terminal, run the independent client test:

   ```sh
   npm run test:interop
   ```

The script connects through Streamable HTTP, verifies the modern protocol era, lists tools, invokes `kinetiq_ping`, lists and reads the server-info resource, and lists and retrieves the connection-test prompt. It exits non-zero on any failed assertion.

To test another local endpoint, set `KINETIQ_MCP_URL` before running the command.

## What counts as completion

- The SDK reports `modern` after connection.
- `kinetiq_ping` appears in `tools/list`.
- Calling `kinetiq_ping` returns the supplied message and server version in `structuredContent`.
- The server-info resource can be listed and read.
- The connection-test prompt can be listed and retrieved.

A unit test or a hand-written HTTP request does not replace this test. Record the SDK version, Node version, command output, and date in `docs/BUILD_PROGRESS.md` after the external client test succeeds.

## Protocol references

- [MCP 2026-07-28 versioning and compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)
- [MCP 2026-07-28 Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
- [Official TypeScript SDK client connection guide](https://ts.sdk.modelcontextprotocol.io/v2/clients/connect.html)
