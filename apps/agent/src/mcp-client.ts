import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export class McpClient {
  private readonly client: Client;
  private readonly transport: StreamableHTTPClientTransport;
  constructor(url: string, token: string) {
    this.client = new Client({ name: "twiggy-agent", version: "1.0.0" });
    this.transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  }
  async connect() { await this.client.connect(this.transport); }
  async listTools() { return this.client.listTools(); }
  async callTool(name: string, arguments_: Record<string, unknown>) { return this.client.callTool({ name, arguments: arguments_ }); }
  async close() { await this.client.close(); }
}
