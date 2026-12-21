import Anthropic from '@anthropic-ai/sdk';

export interface LlmRequest {
  system: Anthropic.TextBlockParam[];
  tools: Anthropic.Tool[];
  messages: Anthropic.MessageParam[];
}
export interface LlmResponse {
  stopReason: string | null;
  content: Anthropic.ContentBlock[];
}
/** The only seam to the model. Tests plug in a scripted fake. */
export interface Llm {
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export class AnthropicLlm implements Llm {
  private client: Anthropic;

  constructor(apiKey: string, private model: string, private maxTokens = 1024) {
    this.client = new Anthropic({ apiKey, maxRetries: 3 });
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const r = await this.client.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      system: req.system,
      tools: req.tools,
      messages: req.messages,
    });
    return { stopReason: r.stop_reason, content: r.content };
  }
}
