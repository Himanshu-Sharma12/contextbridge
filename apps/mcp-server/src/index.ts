import { createInterface } from 'node:readline';
import { ContextBridgeMcpServer, type JsonRpcRequest } from './mcp-server';

const apiBaseUrl = process.env.CONTEXTBRIDGE_API_URL ?? 'http://localhost:3001/api/v1';
const authToken = process.env.CONTEXTBRIDGE_API_TOKEN ?? '';

const server = new ContextBridgeMcpServer(apiBaseUrl, authToken);

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed) as JsonRpcRequest;
    const response = await server.handleRpcRequest(req);
    if (response) {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  } catch {
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      })}\n`,
    );
  }
});
