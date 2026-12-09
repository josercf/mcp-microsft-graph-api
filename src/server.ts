import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAuthTools } from "./tools/auth-tools.js";
import { registerMailTools } from "./tools/mail-tools.js";
import { registerCalendarTools } from "./tools/calendar-tools.js";
import { registerTodoTools } from "./tools/todo-tools.js";
import { registerContactTools } from "./tools/contact-tools.js";
import { registerFileTools } from "./tools/file-tools.js";

// Builds a fully registered server. stdio uses one instance for the process
// lifetime; the stateless HTTP transport builds one per request.
export function createServer(): McpServer {
  const server = new McpServer({
    name: "mcp-microsoft-graph",
    version: "1.0.0",
  });

  registerAuthTools(server);
  registerMailTools(server);
  registerCalendarTools(server);
  registerTodoTools(server);
  registerContactTools(server);
  registerFileTools(server);

  return server;
}
