import Anthropic from "@anthropic-ai/sdk";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";
import { LlmError, type LlmProvider, type LlmRequest, type LlmResult } from "./types.js";

/**
 * Anthropic（Claude API）の提供元。
 * - 構造化出力は output_config.format（type: "json_schema"）で受け取る
 * - Claude の構造化出力が受け付けない制約（maxLength など）は、SDK の変換で
 *   説明文へ移してから送る。上限そのものは呼び出し側（要約エンジン）で検証する
 */
export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  private client: Anthropic;

  constructor(readonly model: string) {
    this.client = new Anthropic();
  }

  private body(req: LlmRequest) {
    const format = jsonSchemaOutputFormat(req.jsonSchema as any);
    return {
      model: this.model,
      system: req.system,
      messages: [
        {
          role: "user" as const,
          content: req.user.map((text) => ({ type: "text" as const, text })),
        },
      ],
      output_config: { format: { type: "json_schema" as const, schema: format.schema } },
    };
  }

  async generateJson(req: LlmRequest): Promise<LlmResult> {
    try {
      const res = await this.client.messages.create({
        ...this.body(req),
        max_tokens: req.maxOutputTokens,
      });
      // 先頭に thinking ブロックが来ることがあるので、type で text を探す
      const rawText = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      let json: unknown = undefined;
      try {
        json = JSON.parse(rawText);
      } catch {
        json = undefined;
      }
      const stop =
        res.stop_reason === "end_turn"
          ? "end"
          : res.stop_reason === "max_tokens"
            ? "max_tokens"
            : res.stop_reason === "refusal"
              ? "refusal"
              : "other";
      return {
        json,
        rawText,
        stop,
        usage: {
          inputTokens:
            res.usage.input_tokens +
            (res.usage.cache_read_input_tokens ?? 0) +
            (res.usage.cache_creation_input_tokens ?? 0),
          outputTokens: res.usage.output_tokens,
        },
      };
    } catch (err) {
      throw toLlmError(err);
    }
  }

  async countInputTokens(req: LlmRequest): Promise<number> {
    try {
      const res = await this.client.messages.countTokens(this.body(req));
      return res.input_tokens;
    } catch (err) {
      throw toLlmError(err);
    }
  }
}

/** SDK の例外を、画面に出せる日本語の説明に置き換える（具体的なものから順に判定） */
function toLlmError(err: unknown): LlmError {
  if (err instanceof Anthropic.CredentialsError) {
    return new LlmError(
      "Anthropic の API キーが見つかりません。.env に ANTHROPIC_API_KEY を設定してから起動し直してください。",
      { cause: err },
    );
  }
  if (err instanceof Anthropic.AuthenticationError) {
    return new LlmError("API キーが正しくないようです（401）。.env の ANTHROPIC_API_KEY を確認してください。", {
      cause: err,
    });
  }
  if (err instanceof Anthropic.PaymentRequiredError) {
    return new LlmError("Anthropic のアカウントの支払い設定に問題があるようです（402）。Console でクレジット残高を確認してください。", {
      cause: err,
    });
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return new LlmError("この API キーでは、このモデルを使う権限がないようです（403）。", { cause: err });
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new LlmError("指定したモデルが見つかりません（404）。.env の LLM_MODEL を確認してください。", {
      cause: err,
    });
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new LlmError("呼び出しの回数か利用額の上限に達しました（429）。少し待ってから、もう一度お試しください。", {
      cause: err,
    });
  }
  if (err instanceof Anthropic.BadRequestError) {
    return new LlmError(`AI への依頼の形が受け付けられませんでした（400）：${err.message}`, { cause: err });
  }
  if (err instanceof Anthropic.OverloadedError || err instanceof Anthropic.InternalServerError) {
    return new LlmError("AI の提供元が混み合っているか、不調のようです。少し待ってから、もう一度お試しください。", {
      cause: err,
    });
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new LlmError("AI の提供元に接続できませんでした。ネットワークを確認してください。", { cause: err });
  }
  if (err instanceof Anthropic.APIError) {
    return new LlmError(`AI の呼び出しに失敗しました（${err.status ?? "不明"}）：${err.message}`, { cause: err });
  }
  return new LlmError(`AI の呼び出しに失敗しました：${String(err)}`, { cause: err });
}
