import { layout } from "./common.js";
import { html } from "./html.js";
import { icon } from "./icons.js";

export function ingestPage(opts: { todayStr: string; pending: number; text?: string; error?: string }): string {
  const hero = html`
    <h1>会話を取り込む</h1>
    <p class="lead">AIとの会話を画面ごとコピーして、そのまま貼り付けてください。部品に切り出して、あなたのノードに足します。</p>`;
  const body = html`
<form method="post" action="/ingest" class="paste" id="ingest-form">
  ${opts.error ? html`<div class="callout callout-error" role="alert">${icon("alert")}<p>${opts.error}</p></div>` : ""}
  <div class="paste-card">
    <div class="progress" hidden><span></span></div>
    <label for="paste-text" class="sr-only">会話のテキスト</label>
    <textarea id="paste-text" name="text" rows="14" required placeholder="ここに会話を貼り付け">${opts.text ?? ""}</textarea>
    <div class="paste-foot">
      <p class="privacy">${icon("lock", 16)}<span>会話の原文は保存しません。部品と出所だけを残します。</span></p>
      <button type="submit" class="btn btn-primary"><span class="spinner" aria-hidden="true"></span><span class="label">取り込む</span></button>
    </div>
  </div>
  <p class="status" role="status" hidden>要約エンジンが会話を読んでいます。数十秒かかることがあります。</p>
</form>`;
  return layout({ title: "会話を取り込む", tab: "ingest", todayStr: opts.todayStr, hero, body, pageClass: "page-ingest", pending: opts.pending });
}
