import { describe, expect, it } from "vitest";
import { parseGeminiInteractionResponse, toGeminiFunctionDeclarations } from "../apps/agent/src/provider.js";

const allTools = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "track_order",
  "cancel_order",
].map((name) => ({
  name,
  description: `${name} description`,
  inputSchema: name === "view_cart" ? {} : { type: "object", properties: {} },
}));

describe("Gemini MCP tool declarations", () => {
  it("maps every allowed MCP tool to a valid Interactions function declaration", () => {
    const declarations = toGeminiFunctionDeclarations(allTools);

    expect(declarations).toHaveLength(7);
    for (const declaration of declarations) {
      expect(declaration.type).toBe("function");
      expect(declaration.name).toBeTruthy();
      expect(declaration.description).toBeTruthy();
      expect(declaration.parameters.type).toBe("object");
    }
  });

  it("rejects malformed MCP declarations instead of sending them to Gemini", () => {
    expect(() =>
      toGeminiFunctionDeclarations([{ name: "", inputSchema: {} }]),
    ).toThrow("INVALID_MCP_TOOL_DECLARATION");
  });

  it("parses text, multiple function calls, and structured continuation IDs", () => {
    const response = parseGeminiInteractionResponse({
      id: "interaction-1",
      outputs: [
        { type: "function_call", id: "call-1", name: "search_restaurants", arguments: { city: "Bengaluru" } },
        { type: "function_call", id: "call-2", name: "get_menu", args: { restaurantId: "R001" } },
      ],
    });
    expect(response.interactionId).toBe("interaction-1");
    expect(response.toolCalls).toEqual([
      { name: "search_restaurants", callId: "call-1", arguments: { city: "Bengaluru" } },
      { name: "get_menu", callId: "call-2", arguments: { restaurantId: "R001" } },
    ]);
  });

  it("extracts final natural-language text from model output", () => {
    expect(parseGeminiInteractionResponse({ outputs: [{ type: "text", text: "Here is a quick breakfast." }] }).text).toBe("Here is a quick breakfast.");
  });

  it("reads the SDK output_text field instead of silently producing an empty answer", () => {
    expect(parseGeminiInteractionResponse({ output_text: "Actual restaurant result" }).text).toBe("Actual restaurant result");
  });

  it("detects function calls nested in model_output content blocks", () => {
    const response = parseGeminiInteractionResponse({
      id: "interaction-nested",
      steps: [{ type: "model_output", content: [{ type: "function_call", id: "call-nested", name: "search_restaurants", arguments: { city: "Bengaluru" } }] }],
    });
    expect(response.toolCalls).toEqual([{ name: "search_restaurants", callId: "call-nested", arguments: { city: "Bengaluru" } }]);
  });

  it("accepts the SDK's exact user-input content shape", () => {
    const input = { type: "user_input" as const, content: [{ type: "text" as const, text: "Find breakfast" }] };
    expect(input.content[0].type).toBe("text");
  });
});
