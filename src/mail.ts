import { config } from "./config.js";
import { t } from "./i18n.js";

/**
 * メールを送る（パスワードを決め直すリンクと、メールアドレスを確かめるリンク）。Resend の API を呼ぶ。
 *   POST https://api.resend.com/emails
 *   見出し：Authorization: Bearer <鍵>・Content-Type: application/json・User-Agent（ないと 403 で断られる）
 *   本文：from・to・subject・text・html　　失敗の返事：{ name, message, statusCode }
 * 環境変数：RESEND_API_KEY（鍵）と MAIL_FROM（差出人。Resend で確認したドメインのアドレス）。
 * どちらかがなければメールは送らない（画面は、運営者に頼むよう案内する。登録したアドレスも確かめない）。
 */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}
export type Mailer = (m: Mail) => Promise<void>;

const ENDPOINT = "https://api.resend.com/emails";

export function resendMailer(key: string, from: string, send: typeof fetch = fetch): Mailer {
  return async (m) => {
    const res = await send(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "User-Agent": "wakeline" },
      body: JSON.stringify({ from, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return;
    const e = (await res.json().catch(() => null)) as { name?: string; message?: string } | null;
    throw new Error(`${res.status} ${e?.name ?? ""} ${e?.message ?? ""}`.trim());
  };
}

/** 環境変数から。設定がなければ null（メールは送れない） */
export function mailerFromEnv(env: NodeJS.ProcessEnv = process.env): Mailer | null {
  const key = env.RESEND_API_KEY?.trim();
  const from = env.MAIL_FROM?.trim();
  return key && from ? resendMailer(key, from) : null;
}

/** パスワードを決め直すリンク。印は # の後ろに置く（# の後ろはサーバーに送られないので、記録に残らない） */
export const resetLink = (token: string) => `${config.appUrl}/#/reset/${token}`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** パスワードを決め直すリンクのメール（今の言語で書く） */
export function resetMail(to: string, token: string): Mail {
  const link = resetLink(token);
  const head = t("Wakeline のパスワードを決め直すためのリンクです。");
  const notes = [t("このリンクは1時間使えます。使えるのは1回だけです。"), t("心当たりがなければ、このメールは無視してください。パスワードは変わりません。")];
  return {
    to,
    subject: t("Wakeline のパスワードの再設定"),
    text: [head, "", link, "", ...notes].join("\n"),
    html: `<p>${esc(head)}</p><p><a href="${esc(link)}">${esc(link)}</a></p><p>${notes.map(esc).join("<br>")}</p>`,
  };
}

/** 招待リンクの印の形（確かめたあと招待に戻すため、確かめるリンクに付ける）。形が違えば付けない */
export const cleanJoin = (v: unknown): string => (typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : "");

/** メールアドレスを確かめるリンク。招待から登録した人は、確かめたあと招待に戻す */
export const verifyLink = (token: string, join = "") => `${config.appUrl}/#/verify/${token}${join ? `?join=${join}` : ""}`;

/** メールアドレスを確かめるリンクのメール（今の言語で書く） */
export function verifyMail(to: string, token: string, join = ""): Mail {
  const link = verifyLink(token, join);
  const head = t("Wakeline に登録したメールアドレスを確かめるためのリンクです。開いて「確定する」を押してください。");
  const notes = [t("このリンクは24時間使えます。"), t("心当たりがなければ、このメールは無視してください。登録は確定しません。")];
  return {
    to,
    subject: t("Wakeline のメールアドレスの確かめ"),
    text: [head, "", link, "", ...notes].join("\n"),
    html: `<p>${esc(head)}</p><p><a href="${esc(link)}">${esc(link)}</a></p><p>${notes.map(esc).join("<br>")}</p>`,
  };
}
