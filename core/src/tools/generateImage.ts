import type { Tool, ToolContext, ToolResult } from "./Tool";

class GenerateImageTool implements Tool {
  name = "generate_image";
  description =
    "Generate an image from a text prompt. Use it only when the user asks for a picture, illustration, logo, or other visual artifact.";
  parameters = {
    type: "object" as const,
    properties: {
      prompt: {
        type: "string" as const,
        description: "Detailed description of the image to generate.",
      },
    },
    required: ["prompt"],
    additionalProperties: false,
  };

  async execute(ctx: ToolContext, args: unknown): Promise<ToolResult> {
    const input = args as { prompt?: unknown } | null | undefined;
    if (typeof input?.prompt !== "string" || !input.prompt.trim()) {
      throw new Error("generate_image expects a non-empty 'prompt' string");
    }

    if (!ctx.generateImage) {
      return { output: "Image generation is not available for the active model.", isError: true };
    }

    // Paid request: it goes through the same gate as shell and writeFile, so
 // tools.approval: "deny" really blocks it instead of only silencing it.
 const decision = await ctx.approve({
 tool: this.name,
 kind: "exec",
 subject: input.prompt,
 });
 if (decision === "deny") {
 return { output: "Image generation rejected by the user", isError: true };
 }

 const response = await ctx.generateImage(input.prompt);

    return {
      output: response.text || "Image generated",
      ...(response.images?.length ? { images: response.images } : {}),
    };
  }
}

export { GenerateImageTool };
