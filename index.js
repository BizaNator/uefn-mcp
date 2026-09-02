import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createUeFnMcpServer } from './src/server.js';

const server = createUeFnMcpServer();
const transport = new StdioServerTransport();
await server.connect(transport);
