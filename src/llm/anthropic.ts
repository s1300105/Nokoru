import Anthropic from "@anthropic-ai/sdk";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";
import { LlmError, type LlmProvider, type LlmRequest, type LlmResult } from "./types.js";
import { t } from "../i18n.js";

/**
 * Anthropic（Claude API）。構造化出力は output_config.format（type: "json_schema"）で受け取る。
 * Claude の構造化出力が受け付けない制約は、SDK の変換で説明文へ移してから送る。
 */
export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  private client: Anthropic | null = null;

  async generateJson(req: LlmRequest): Promise<LlmResult> {
    try {
      this.client ??= new Anthropic();
      const format = jsonSchemaOutputFormat(req.jsonSchema as never);
      const res = await this.client.messages.create({
        model: req.model,
        max_tokens: req.maxOutputTokens,
        system: req.system,
        messages: [{ role: "user", content: req.user }],
        output_config: { effort: req.effort, format: { type: "json_schema", schema: format.schema } },
      });
      // 先頭に thinking ブロックが来ることがあるので、type で text を探す
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
      let json: unknown;
      try {
        json = JSON.parse(text);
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
      return { json, stop, usage: { input: res.usage.input_tokens, output: res.usage.output_tokens } };
    } catch (err) {
      throw toLlmError(err);
    }
  }
}

/** SDK の例外を、画面に出せる日本語の説明に置き換える（具体的なものから順に判定） */
function toLlmError(err: unknown): LlmError {
  const e = (msg: string) => new LlmError(msg, { cause: err });
  if (err instanceof Anthropic.CredentialsError)
    return e(t("Anthropic の API キーが見つかりません。.env に ANTHROPIC_API_KEY を設定してから起動し直してください。"));
  if (err instanceof Anthropic.AuthenticationError)
    return e(t("API キーが正しくないようです（401）。.env の ANTHROPIC_API_KEY を確認してください。"));
  if (err instanceof Anthropic.PaymentRequiredError)
    return e(t("Anthropic のアカウントの支払い設定に問題があるようです（402）。Console でクレジット残高を確認してください。"));
  if (err instanceof Anthropic.PermissionDeniedError) return e(t("この API キーでは、このモデルを使う権限がないようです（403）。"));
  if (err instanceof Anthropic.NotFoundError) return e(t("指定したモデルが見つかりません（404）。.env の LLM_MODEL を確認してください。"));
  if (err instanceof Anthropic.RateLimitError)
    return e(t("呼び出しの回数か利用額の上限に達しました（429）。少し待ってから、もう一度お試しください。"));
  if (err instanceof Anthropic.BadRequestError) return e(t("AI への依頼の形が受け付けられませんでした（400）：{0}", err.message));
  if (err instanceof Anthropic.OverloadedError || err instanceof Anthropic.InternalServerError)
    return e(t("AI の提供元が混み合っているか、不調のようです。少し待ってから、もう一度お試しください。"));
  if (err instanceof Anthropic.APIConnectionError) return e(t("AI の提供元に接続できませんでした。ネットワークを確認してください。"));
  if (err instanceof Anthropic.APIError) return e(t("AI の呼び出しに失敗しました（{0}）：{1}", err.status ?? t("不明"), err.message));
  return e(t("AI の呼び出しに失敗しました：{0}", String(err)));
}
